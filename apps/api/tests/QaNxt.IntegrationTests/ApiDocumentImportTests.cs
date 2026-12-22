using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Infrastructure.Persistence;
using ApiEndpointEntity = QaNxt.Domain.Applications.ApiEndpoint;

namespace QaNxt.IntegrationTests;

/// <summary>
/// API-001 and API-002 through the API: an OpenAPI document is compared with what discovery
/// observed, and turned into tests for what it can test, with the reason for everything else.
/// </summary>
[Collection(ApiCollection.Name)]
public class ApiDocumentImportTests(ApiFactory factory)
{
    private sealed record AppIdResponse(Guid Id);

    private const string Document = """
        openapi: 3.0.3
        info: { title: Orders API }
        servers: [ { url: https://shop.example.test/api/v1 } ]
        paths:
          /orders/{id}:
            get:
              summary: Read an order
              parameters: [ { name: id, in: path, required: true, example: ord-42 } ]
              responses:
                '200':
                  description: ok
                  content: { application/json: { example: { id: ord-42, total: 12.5 } } }
          /customers/{customerId}:
            get:
              parameters: [ { name: customerId, in: path, required: true } ]
              responses: { '200': { description: ok } }
          /orders:
            post:
              responses: { '201': { description: made } }
          /reports:
            get:
              responses: { default: { description: whatever } }
        """;

    private async Task<(TestTenant Tenant, Guid ApplicationId)> ApplicationAsync()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Docs", key = $"D{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<ProjectResponse>(ApiFactory.Json);
        var application = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", new
        {
            projectId = project!.Id, name = "Shop", baseUrl = "https://shop.example.test/", description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<AppIdResponse>(ApiFactory.Json);
        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("seeding observed endpoints in a test");
        var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
        ApiEndpointEntity Seen(string method, string url, string type) => new()
        {
            OrganizationId = tenant.OrganizationId, ApplicationId = application!.Id, Method = method, UrlTemplate = url, SampleUrl = url,
            ResponseContentType = type, LastStatusCode = 200, LastSeenAt = DateTimeOffset.UtcNow
        };
        db.ApiEndpoints.AddRange(
            Seen("GET", "https://shop.example.test/api/v1/orders/ord-7", "application/json"),
            Seen("GET", "https://shop.example.test/api/v1/admin/export", "application/json"),
            Seen("GET", "https://shop.example.test/account", "text/html"));
        await db.SaveChangesAsync();
        return (tenant, application!.Id);
    }

    [Fact]
    public async Task The_document_is_compared_with_what_discovery_observed()
    {
        var (tenant, applicationId) = await ApplicationAsync();
        var response = await tenant.Client.PostAsJsonAsync($"/api/v1/testcases/api-document/{applicationId}/compare", new { document = Document }, ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = json.RootElement;
        root.GetProperty("operationsDocumented").GetInt32().Should().Be(4);
        root.GetProperty("matched").EnumerateArray().Select(m => m.GetProperty("operation").GetProperty("path").GetString()).Should().Equal("/api/v1/orders/{id}");
        root.GetProperty("undocumented").EnumerateArray().Select(e => e.GetProperty("urlTemplate").GetString())
            .Should().Equal("https://shop.example.test/api/v1/admin/export");
        root.GetProperty("pagesLeftOut").GetInt32().Should().Be(1);
        root.GetProperty("notExercised").GetArrayLength().Should().Be(3);
    }

    [Fact]
    public async Task Each_operation_is_tested_or_says_why_it_was_not()
    {
        var (tenant, applicationId) = await ApplicationAsync();
        var response = await tenant.Client.PostAsJsonAsync($"/api/v1/testcases/api-document/{applicationId}/generate", new { document = Document }, ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var outcomes = json.RootElement.GetProperty("operations").EnumerateArray()
            .ToDictionary(o => $"{o.GetProperty("method").GetString()} {o.GetProperty("path").GetString()}");
        outcomes["GET /api/v1/orders/{id}"].GetProperty("testsCreated").GetInt32().Should().Be(2, "the documented answer and an identifier nothing owns");
        outcomes["GET /api/v1/customers/{customerId}"].GetProperty("skippedBecause").GetString().Should().Contain("no example for the path parameter \"customerId\"");
        outcomes["POST /api/v1/orders"].GetProperty("skippedBecause").GetString().Should().Contain("changes data");
        outcomes["GET /api/v1/reports"].GetProperty("skippedBecause").GetString().Should().Contain("declares no success response");

        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("reading generated tests in a test");
        var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
        var names = await db.TestCases.Where(t => t.ApplicationId == applicationId).Select(t => t.Name).ToListAsync();
        names.Should().BeEquivalentTo("GET /api/v1/orders/{id} answers as documented",
            "GET /api/v1/orders/{id} answers 404 for an identifier that does not exist");
        var notFoundPath = await db.TestSteps.Where(s => s.TestCase!.Name == "GET /api/v1/orders/{id} answers 404 for an identifier that does not exist")
            .Select(s => s.ApiRequestJson).SingleAsync();
        notFoundPath.Should().Contain("/api/v1/orders/qanxt-nonexistent-0000", "the documented example ord-42 is a record that exists").And.NotContain("ord-42");
        var checks = await db.Assertions.Where(a => a.TestStep!.TestCase!.Name == "GET /api/v1/orders/{id} answers as documented")
            .Select(a => new { a.Type, a.ExpectedValue, a.AttributeName }).ToListAsync();
        checks.Should().Contain(a => a.Type == QaNxt.Domain.Enums.AssertionType.HttpStatusEquals && a.ExpectedValue == "200");
        checks.Should().Contain(a => a.Type == QaNxt.Domain.Enums.AssertionType.ResponseJsonPathExists && a.AttributeName == "$", "the document declares a JSON answer");
        checks.Should().Contain(a => a.Type == QaNxt.Domain.Enums.AssertionType.ResponseJsonPathExists && a.AttributeName == "total", "a field the document's example carries");
    }

    [Fact]
    public async Task A_document_that_is_not_one_is_refused_with_the_reason()
    {
        var (tenant, applicationId) = await ApplicationAsync();
        var response = await tenant.Client.PostAsJsonAsync($"/api/v1/testcases/api-document/{applicationId}/compare", new { document = "{ \"hello\": 1 }" }, ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        // The list of formats it names grew with GraphQL and WSDL (API-001).
        (await response.Content.ReadAsStringAsync()).Should().Contain("not OpenAPI 3, Swagger 2, a Postman v2 collection, a GraphQL schema or a WSDL");
    }

    private async Task<List<(string Name, string Request, List<(QaNxt.Domain.Enums.AssertionType Type, string? Expected, string? Subject)> Checks)>> StoredAsync(Guid applicationId)
    {
        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("reading generated tests in a test");
        var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
        var steps = await db.TestSteps.Where(s => s.TestCase!.ApplicationId == applicationId)
            .Select(s => new { s.TestCase!.Name, s.ApiRequestJson, Checks = s.Assertions.Select(a => new { a.Type, a.ExpectedValue, a.AttributeName }).ToList() }).ToListAsync();
        return steps.Select(s => (s.Name, s.ApiRequestJson ?? "", s.Checks.Select(c => (c.Type, c.ExpectedValue, c.AttributeName)).ToList())).ToList();
    }

    [Fact]
    public async Task A_graphql_schema_becomes_a_query_test_per_root_field_and_mutations_wait_for_permission()
    {
        var (tenant, applicationId) = await ApplicationAsync();
        const string schema = """
            # endpoint: /api/graphql
            type Order { id: ID! total: Float }
            type Query { orders: [Order!]! order(id: ID!): Order }
            type Mutation { resetDemo: Boolean }
            """;
        var response = await tenant.Client.PostAsJsonAsync($"/api/v1/testcases/api-document/{applicationId}/generate", new { document = schema }, ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        json.RootElement.GetProperty("format").GetString().Should().Be("GraphQL schema");
        var skipped = json.RootElement.GetProperty("operations").EnumerateArray()
            .ToDictionary(o => o.GetProperty("name").GetString()!, o => o.TryGetProperty("skippedBecause", out var s) ? s.GetString() : null);
        skipped["query orders"].Should().BeNull();
        skipped["query order"].Should().Contain("the argument \"id\" of order").And.EndWith("nothing but an error", "GraphQL answers an unknown id with an error, not a 404");
        skipped["mutation resetDemo"].Should().Contain("changes data", "a mutation is a write though every GraphQL call is a POST");

        var test = (await StoredAsync(applicationId)).Single();
        test.Name.Should().Be("POST /api/graphql answers as documented");
        test.Request.Should().Contain("query { orders { id total } }").And.Contain("application/json");
        test.Checks.Should().Contain(c => c.Type == QaNxt.Domain.Enums.AssertionType.ResponseCarriesNoError, "a GraphQL error answers 200 with an errors list");
        test.Checks.Should().Contain(c => c.Type == QaNxt.Domain.Enums.AssertionType.ResponseJsonPathExists && c.Subject == "data.orders", "the schema declares it non-null");
    }

    [Fact]
    public async Task A_wsdl_becomes_a_soap_call_with_its_action_and_expects_the_response_element()
    {
        var (tenant, applicationId) = await ApplicationAsync();
        const string wsdl = """
            <definitions name="Rates" targetNamespace="urn:rates" xmlns="http://schemas.xmlsoap.org/wsdl/"
                xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:tns="urn:rates">
              <types><xsd:schema targetNamespace="urn:rates">
                <xsd:element name="GetRates"><xsd:complexType><xsd:sequence/></xsd:complexType></xsd:element>
                <xsd:element name="GetRatesResponse" type="xsd:string"/>
              </xsd:schema></types>
              <message name="In"><part name="body" element="tns:GetRates"/></message>
              <message name="Out"><part name="body" element="tns:GetRatesResponse"/></message>
              <portType name="P"><operation name="GetRates"><input message="tns:In"/><output message="tns:Out"/></operation></portType>
              <binding name="B" type="tns:P"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
                <operation name="GetRates"><soap:operation soapAction="urn:rates#GetRates"/></operation></binding>
              <service name="S"><port name="P" binding="tns:B"><soap:address location="http://anywhere.test/soap"/></port></service>
            </definitions>
            """;
        var response = await tenant.Client.PostAsJsonAsync($"/api/v1/testcases/api-document/{applicationId}/generate", new { document = wsdl }, ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        var test = (await StoredAsync(applicationId)).Single();
        test.Name.Should().Be("POST /soap answers as documented");
        test.Request.Should().Contain("text/xml").And.Contain("SOAPAction").And.Contain("urn:rates#GetRates").And.Contain("soap:Envelope");
        test.Checks.Should().Contain(c => c.Type == QaNxt.Domain.Enums.AssertionType.ResponseBodyContains && c.Expected == "GetRatesResponse");
        test.Checks.Should().NotContain(c => c.Type == QaNxt.Domain.Enums.AssertionType.ResponseJsonPathExists, "a SOAP answer is XML");
    }
}
