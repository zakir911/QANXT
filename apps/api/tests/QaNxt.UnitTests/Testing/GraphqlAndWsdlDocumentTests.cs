using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Testing;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>
/// API-001, the rest: a GraphQL schema (SDL or introspection) and a WSDL become documented operations,
/// with only what the document states used, and every operation that cannot be sent from it alone
/// said rather than invented.
/// </summary>
public class GraphqlAndWsdlDocumentTests
{
    private const string Sdl = """"
        # endpoint: /api/graphql
        "An order"
        scalar Money
        type Order { id: ID! total: Money status: Status lines: [Line!]! customer: Customer placedBy: Clerk }
        type Line { sku: String qty: Int }
        type Customer { name: String }
        enum Status { OPEN SHIPPED }
        type Query {
          """Every order"""
          orders(first: Int = 10, currency: String = "GBP"): [Order!]!
          order(id: ID!): Order
          me: Customer
          version: String
        }
        type Mutation { resetDemo: Boolean  cancel(id: ID!): Order }
        """";

    private static string Query(ApiDocumentOperation op) => JsonDocument.Parse(op.RequestExampleJson!).RootElement.GetProperty("query").GetString()!;

    [Fact]
    public void A_schema_gives_one_operation_per_root_field_posted_to_the_endpoint_it_names()
    {
        var model = ApiDocument.Parse(Sdl);
        model.Format.Should().Be("GraphQL schema");
        model.Operations.Select(o => o.Name).Should().Equal("query orders", "query order", "query me", "query version", "mutation resetDemo", "mutation cancel");
        model.Operations.Should().OnlyContain(o => o.Method == "POST" && o.Path == "/api/graphql" && o.ExpectedStatus == 200 && o.ResponseIsJson);
        model.Notes.Should().NotContain(n => n.Contains("/graphql."), "the endpoint was named");
    }

    [Fact]
    public void A_query_selects_the_scalar_fields_and_a_default_or_string_default_is_not_a_required_argument()
    {
        var ops = ApiDocument.Parse(Sdl).Operations;
        Query(ops.Single(o => o.Name == "query orders")).Should().Be("query { orders { id total status } }",
            "a declared scalar is selected bare; a type the schema never defines (Clerk) is not assumed to be one");
        Query(ops.Single(o => o.Name == "query version")).Should().Be("query { version }");
        ops.Single(o => o.Name == "query orders").RequiredJsonPaths.Should().Equal("data.orders");
        ops.Single(o => o.Name == "query me").RequiredJsonPaths.Should().BeNull("a nullable field may be null");
    }

    [Fact]
    public void A_required_argument_with_no_default_leaves_the_field_unsent_and_says_which()
    {
        var order = ApiDocument.Parse(Sdl).Operations.Single(o => o.Name == "query order");
        order.SamplePath.Should().BeNull();
        order.MissingExample.Should().Be("the argument \"id\" of order");
    }

    [Fact]
    public void Queries_are_reads_and_mutations_are_writes_though_both_are_posts()
    {
        var ops = ApiDocument.Parse(Sdl).Operations;
        ops.Where(o => o.Name!.StartsWith("query")).Should().OnlyContain(o => o.Writes == false);
        ops.Where(o => o.Name!.StartsWith("mutation")).Should().OnlyContain(o => o.Writes == true);
    }

    [Fact]
    public void Without_a_named_endpoint_the_default_is_used_and_said()
    {
        var model = ApiDocument.Parse("type Query { ping: String }");
        model.Operations.Single().Path.Should().Be("/graphql");
        model.Notes.Should().Contain(n => n.Contains("sent to /graphql") && n.Contains("# endpoint:"));
    }

    [Fact]
    public void An_introspection_result_reads_the_same_as_the_schema_it_describes()
    {
        const string introspection = """
            {"data":{"__schema":{"queryType":{"name":"Root"},"mutationType":null,"types":[
              {"kind":"OBJECT","name":"Root","fields":[
                {"name":"orders","args":[{"name":"first","type":{"kind":"SCALAR","name":"Int"},"defaultValue":"10"}],
                 "type":{"kind":"NON_NULL","name":null,"ofType":{"kind":"LIST","name":null,"ofType":{"kind":"OBJECT","name":"Order"}}}},
                {"name":"order","args":[{"name":"id","type":{"kind":"NON_NULL","name":null,"ofType":{"kind":"SCALAR","name":"ID"}},"defaultValue":null}],
                 "type":{"kind":"OBJECT","name":"Order"}}]},
              {"kind":"OBJECT","name":"Order","fields":[
                {"name":"id","args":[],"type":{"kind":"SCALAR","name":"ID"}},
                {"name":"owner","args":[],"type":{"kind":"OBJECT","name":"Customer"}}]},
              {"kind":"SCALAR","name":"ID","fields":null}]}}}
            """;
        var model = ApiDocument.Parse(introspection);
        model.Format.Should().Be("GraphQL introspection");
        Query(model.Operations.Single(o => o.Name == "query orders")).Should().Be("query { orders { id } }");
        model.Operations.Single(o => o.Name == "query orders").RequiredJsonPaths.Should().Equal("data.orders");
        model.Operations.Single(o => o.Name == "query order").MissingExample.Should().Contain("\"id\"");
    }

    private const string Wsdl11 = """
        <?xml version="1.0"?>
        <definitions name="RateService" targetNamespace="urn:rates" xmlns="http://schemas.xmlsoap.org/wsdl/"
            xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:tns="urn:rates">
          <types>
            <xsd:schema targetNamespace="urn:rates">
              <xsd:element name="GetRates"><xsd:complexType><xsd:sequence>
                <xsd:element name="currency" type="xsd:string" default="GBP"/>
                <xsd:element name="asOf" type="xsd:date" minOccurs="0"/>
              </xsd:sequence></xsd:complexType></xsd:element>
              <xsd:element name="GetRatesResponse" type="xsd:string"/>
              <xsd:element name="GetQuote"><xsd:complexType><xsd:sequence>
                <xsd:element name="weightKg" type="xsd:decimal"/>
              </xsd:sequence></xsd:complexType></xsd:element>
              <xsd:element name="BookShipment"><xsd:complexType><xsd:sequence/></xsd:complexType></xsd:element>
            </xsd:schema>
          </types>
          <message name="GetRatesIn"><part name="body" element="tns:GetRates"/></message>
          <message name="GetRatesOut"><part name="body" element="tns:GetRatesResponse"/></message>
          <message name="GetQuoteIn"><part name="body" element="tns:GetQuote"/></message>
          <message name="BookIn"><part name="body" element="tns:BookShipment"/></message>
          <portType name="RatePort">
            <operation name="GetRates"><input message="tns:GetRatesIn"/><output message="tns:GetRatesOut"/></operation>
            <operation name="GetQuote"><input message="tns:GetQuoteIn"/></operation>
            <operation name="BookShipment"><input message="tns:BookIn"/></operation>
          </portType>
          <binding name="RateBinding" type="tns:RatePort">
            <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
            <operation name="GetRates"><soap:operation soapAction="urn:rates#GetRates"/></operation>
            <operation name="GetQuote"><soap:operation soapAction="urn:rates#GetQuote"/></operation>
            <operation name="BookShipment"><soap:operation soapAction="urn:rates#Book"/></operation>
          </binding>
          <service name="Rates"><port name="RatePort" binding="tns:RateBinding"><soap:address location="https://rates.example.com/soap/rates"/></port></service>
        </definitions>
        """;

    [Fact]
    public void A_wsdl_gives_one_operation_per_bound_operation_sent_to_the_service_path_with_its_action()
    {
        var model = ApiDocument.Parse(Wsdl11);
        model.Format.Should().Be("WSDL 1.1 (SOAP 1.1)");
        model.Title.Should().Be("RateService");
        var rates = model.Operations.Single(o => o.Name == "GetRates");
        rates.Method.Should().Be("POST");
        rates.Path.Should().Be("/soap/rates");
        rates.Headers!["SOAPAction"].Should().Be("\"urn:rates#GetRates\"");
        rates.RequestContentType.Should().StartWith("text/xml");
        rates.ResponseMustContain.Should().Be("GetRatesResponse");
        model.Notes.Should().Contain(n => n.Contains("https://rates.example.com") && n.Contains("/soap/rates"));
    }

    [Fact]
    public void The_envelope_carries_required_elements_from_their_default_and_leaves_optional_ones_out()
    {
        var envelope = ApiDocument.Parse(Wsdl11).Operations.Single(o => o.Name == "GetRates").RequestExampleJson!;
        envelope.Should().Contain("<tns:GetRates xmlns:tns=\"urn:rates\"><currency>GBP</currency></tns:GetRates>");
        envelope.Should().NotContain("asOf");
        envelope.Should().Contain("http://schemas.xmlsoap.org/soap/envelope/");
    }

    [Fact]
    public void A_required_element_with_no_value_leaves_the_operation_unsent_and_names_it()
    {
        var quote = ApiDocument.Parse(Wsdl11).Operations.Single(o => o.Name == "GetQuote");
        quote.SamplePath.Should().BeNull();
        quote.MissingExample.Should().Be("the element \"weightKg\"");
    }

    [Fact]
    public void An_operation_not_named_as_a_read_is_treated_as_a_write_and_said()
    {
        var model = ApiDocument.Parse(Wsdl11);
        model.Operations.Single(o => o.Name == "GetRates").Writes.Should().BeFalse();
        model.Operations.Single(o => o.Name == "BookShipment").Writes.Should().BeTrue();
        model.Notes.Should().Contain(n => n.Contains("BookShipment is treated as a write"));
    }

    [Fact]
    public void A_wsdl_cannot_make_the_parser_read_a_file_or_fetch_an_address()
    {
        var hostile = "<?xml version=\"1.0\"?><!DOCTYPE d [<!ENTITY x SYSTEM \"file:///etc/passwd\">]>"
            + "<definitions xmlns=\"http://schemas.xmlsoap.org/wsdl/\">&x;</definitions>";
        var act = () => ApiDocument.Parse(hostile);
        act.Should().Throw<FormatException>().WithMessage("*not well formed*");
    }

    [Fact]
    public void Xml_that_is_not_wsdl_11_is_refused_by_name()
    {
        FluentActions.Invoking(() => ApiDocument.Parse("<description xmlns=\"http://www.w3.org/ns/wsdl\"/>"))
            .Should().Throw<FormatException>().WithMessage("*WSDL 2.0*");
        FluentActions.Invoking(() => ApiDocument.Parse("<html/>"))
            .Should().Throw<FormatException>().WithMessage("*not a WSDL 1.1*");
    }

    [Fact]
    public void The_existing_formats_still_read_as_before()
    {
        ApiDocument.Parse("""{"openapi":"3.0.0","paths":{"/a":{"get":{"responses":{"200":{"description":"ok"}}}}}}""")
            .Operations.Single().Path.Should().Be("/a");
    }
}
