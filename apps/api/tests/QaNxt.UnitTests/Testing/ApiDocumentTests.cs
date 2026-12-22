using FluentAssertions;
using QaNxt.Application.Testing;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>
/// API-001 and API-002: an OpenAPI 3 (YAML or JSON), Swagger 2 or Postman v2 document is read into
/// the operations it declares, using only what it states, and compared with what discovery observed.
/// </summary>
public class ApiDocumentTests
{
    private const string OpenApiYaml = """
        openapi: 3.0.3
        info:
          title: Orders API
        servers:
          - url: https://shop.test/api/v1
        security:
          - bearer: []
        components:
          parameters:
            OrderId:
              name: id
              in: path
              required: true
              schema: { type: string, example: ord-42 }
          schemas:
            Order:
              type: object
              properties:
                id: { type: string, example: ord-42 }
                total: { type: number, example: 12.5 }
        paths:
          /orders/{id}:
            parameters:
              - $ref: '#/components/parameters/OrderId'
            get:
              summary: Read an order
              responses:
                '404': { description: missing }
                '200':
                  description: ok
                  content:
                    application/json:
                      schema: { $ref: '#/components/schemas/Order' }
            delete:
              responses:
                '204': { description: gone }
          /customers/{customerId}/orders:
            get:
              parameters:
                - { name: customerId, in: path, required: true, schema: { type: string } }
              responses:
                '200': { description: ok }
          /health:
            get:
              security: []
              parameters:
                - { name: verbose, in: query, required: true, example: true }
              responses:
                '200': { description: ok }
          /orders:
            post:
              requestBody:
                content:
                  application/json:
                    example: { item: book, quantity: 2 }
              responses:
                '201': { description: made }
        """;

    [Fact]
    public void An_openapi_yaml_document_gives_every_operation_with_its_base_path_examples_and_security()
    {
        var doc = ApiDocument.Parse(OpenApiYaml);
        doc.Format.Should().Be("OpenAPI 3");
        doc.Title.Should().Be("Orders API");
        doc.Operations.Select(o => $"{o.Method} {o.Path}").Should().BeEquivalentTo(
            "GET /api/v1/orders/{id}", "DELETE /api/v1/orders/{id}", "GET /api/v1/customers/{customerId}/orders", "GET /api/v1/health", "POST /api/v1/orders");

        var read = doc.Operations.Single(o => o.Method == "GET" && o.Path.EndsWith("{id}"));
        read.SamplePath.Should().Be("/api/v1/orders/ord-42", "the shared parameter's reference is followed to its example");
        read.ExpectedStatus.Should().Be(200, "the lowest success code, not the first listed");
        read.ResponseExampleJson.Should().Be("""{"id":"ord-42","total":12.5}""", "built from the schema's own examples");
        read.RequiresAuthentication.Should().BeTrue("the document's root security applies");
        read.Name.Should().Be("Read an order");
        read.ResponseIsJson.Should().BeTrue("its success response declares JSON content");

        var nested = doc.Operations.Single(o => o.Path.Contains("customers"));
        nested.SamplePath.Should().BeNull();
        nested.MissingExample.Should().Be("the path parameter \"customerId\"");

        var health = doc.Operations.Single(o => o.Path.EndsWith("health"));
        health.RequiresAuthentication.Should().BeFalse("an empty security list on the operation lifts the root requirement");
        health.SamplePath.Should().Be("/api/v1/health?verbose=true", "a required query parameter is filled from its example");
        health.ResponseIsJson.Should().BeFalse("its success response declares no content, so nothing says it is JSON");

        doc.Operations.Single(o => o.Method == "POST").RequestExampleJson.Should().Be("""{"item":"book","quantity":2}""");
        doc.Operations.Single(o => o.Method == "DELETE").ExpectedStatus.Should().Be(204);
    }

    [Fact]
    public void A_swagger_2_document_uses_its_base_path_x_example_and_response_examples()
    {
        var doc = ApiDocument.Parse("""
            { "swagger": "2.0", "info": { "title": "Legacy" }, "basePath": "/v2",
              "paths": { "/pets/{petId}": { "get": {
                  "parameters": [ { "name": "petId", "in": "path", "required": true, "type": "integer", "x-example": 7 } ],
                  "responses": { "200": { "description": "ok", "examples": { "application/json": { "name": "Rex" } } } } } },
                "/pets": { "post": {
                  "parameters": [ { "name": "body", "in": "body", "schema": { "type": "object", "properties": { "name": { "type": "string", "example": "Tom" } } } } ],
                  "responses": { "201": { "description": "made" } } } } } }
            """);
        doc.Format.Should().Be("Swagger 2");
        var get = doc.Operations.Single(o => o.Method == "GET");
        (get.Path, get.SamplePath, get.ResponseExampleJson).Should().Be(("/v2/pets/{petId}", "/v2/pets/7", """{"name":"Rex"}"""));
        get.RequiresAuthentication.Should().BeFalse();
        get.ResponseIsJson.Should().BeTrue();
        doc.Operations.Single(o => o.Method == "POST").ResponseIsJson.Should().BeFalse("its 201 has no schema");
        doc.Operations.Single(o => o.Method == "POST").RequestExampleJson.Should().Be("""{"name":"Tom"}""");
    }

    [Fact]
    public void A_postman_collection_walks_its_folders_and_fills_variables_from_the_collection()
    {
        var doc = ApiDocument.Parse("""
            { "info": { "name": "Shop", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
              "auth": { "type": "bearer" },
              "variable": [ { "key": "baseUrl", "value": "https://shop.test" }, { "key": "orderId", "value": "ord-9" } ],
              "item": [
                { "name": "Orders", "item": [
                  { "name": "Read", "request": { "method": "GET", "url": { "raw": "{{baseUrl}}/api/orders/:id", "path": ["api", "orders", ":id"],
                      "variable": [ { "key": "id", "value": "ord-1" } ] } },
                    "response": [ { "code": 200, "body": "{\"id\":\"ord-1\"}" } ] },
                  { "name": "By var", "request": { "method": "GET", "url": "{{baseUrl}}/api/orders/{{orderId}}" } },
                  { "name": "Unknown", "request": { "method": "GET", "url": "{{baseUrl}}/api/things/:thing" } } ] },
                { "name": "Status", "request": { "method": "GET", "auth": { "type": "noauth" }, "url": "{{baseUrl}}/status?full=1" } } ] }
            """);
        doc.Format.Should().Be("Postman collection");
        var read = doc.Operations.Single(o => o.Name == "Read");
        (read.Path, read.SamplePath, read.ExpectedStatus, read.ResponseExampleJson, read.RequiresAuthentication)
            .Should().Be(("/api/orders/{id}", "/api/orders/ord-1", 200, """{"id":"ord-1"}""", true));
        doc.Operations.Single(o => o.Name == "By var").SamplePath.Should().Be("/api/orders/ord-9");
        doc.Operations.Single(o => o.Name == "Unknown").MissingExample.Should().Be("the path variable \"thing\"");
        var status = doc.Operations.Single(o => o.Name == "Status");
        (status.SamplePath, status.RequiresAuthentication).Should().Be(("/status?full=1", false));
    }

    [Theory]
    [InlineData("")]
    [InlineData("{ \"name\": \"not an api document\" }")]
    [InlineData("{ broken json")]
    [InlineData("- just\n- a list")]
    public void Something_that_is_not_an_api_document_is_refused_with_the_reason(string text)
        => FluentActions.Invoking(() => ApiDocument.Parse(text)).Should().Throw<FormatException>().Which.Message.Should().NotBeNullOrWhiteSpace();

    [Fact]
    public void The_expected_status_is_the_lowest_success_code_whatever_order_the_document_lists_them_in()
    {
        var doc = ApiDocument.Parse("""
            { "openapi": "3.0.0", "info": { "title": "x" },
              "paths": { "/a": { "put": { "responses": { "201": { "description": "made" }, "500": { "description": "x" }, "200": { "description": "kept" } } } } } }
            """);
        doc.Operations.Single().ExpectedStatus.Should().Be(200);
    }

    [Fact]
    public void A_reference_to_another_file_is_noted_and_not_followed()
    {
        var doc = ApiDocument.Parse("""
            { "openapi": "3.0.0", "info": { "title": "x" },
              "paths": { "/a": { "get": { "parameters": [ { "$ref": "other.yaml#/p" } ], "responses": { "200": { "description": "ok" } } } } } }
            """);
        doc.Notes.Should().Contain(n => n.Contains("other.yaml"));
        doc.Operations.Should().ContainSingle();
    }

    private static ObservedEndpoint Seen(string method, string url, string? type = "application/json")
        => new(Guid.NewGuid(), method, url, type, 3);

    [Fact]
    public void Observed_endpoints_the_document_does_not_list_are_named_and_documented_ones_nothing_reached_are_listed()
    {
        var doc = ApiDocument.Parse(OpenApiYaml);
        var literal = Seen("GET", "https://shop.test/api/v1/orders/ord-7");
        var templated = Seen("GET", "https://shop.test/api/v1/orders/{id}");
        var extra = Seen("GET", "https://shop.test/api/v1/admin/export?format={v}");
        var page = Seen("GET", "https://shop.test/account", "text/html; charset=utf-8");
        var wrongMethod = Seen("PUT", "https://shop.test/api/v1/orders/ord-7");
        var result = ApiDocumentComparer.Compare(doc, new[] { literal, templated, extra, page, wrongMethod });

        result.Matched.Should().ContainSingle().Which.Observed.Should().BeEquivalentTo(new[] { literal, templated });
        result.Undocumented.Should().BeEquivalentTo(new[] { extra, wrongMethod }, "a method the document does not list for the path is undocumented");
        result.PagesLeftOut.Should().Be(1, "an HTML page is not an API endpoint");
        result.NotExercised.Select(o => $"{o.Method} {o.Path}").Should().BeEquivalentTo(
            "DELETE /api/v1/orders/{id}", "GET /api/v1/customers/{customerId}/orders", "GET /api/v1/health", "POST /api/v1/orders");
    }

    [Theory]
    [InlineData("/orders/{id}", "/orders/ord-1", true)]
    [InlineData("/orders/{id}", "/orders/{v}", true)]
    [InlineData("/orders/mine", "/orders/{id}", false)]
    [InlineData("/Orders/Mine", "/orders/mine", true)]
    [InlineData("/orders/{id}", "/orders/ord-1/items", false)]
    [InlineData("/orders/", "/orders", true)]
    public void A_path_matches_segment_by_segment(string documented, string observed, bool matches)
        => ApiDocumentComparer.Matches(documented, observed).Should().Be(matches);
}
