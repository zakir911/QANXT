using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>
/// API-003 and API-006 from an imported OpenAPI document: what each field of a successful answer
/// may be (type, null, absent, enumeration), and a request per value the request schema forbids.
/// </summary>
public class TheSchemaDecidesWhatAFieldMayBeTests
{
    private const string Doc = """
    {
      "openapi": "3.0.3", "info": { "title": "Payees" },
      "paths": {
        "/payees": {
          "get": {
            "parameters": [ { "name": "status", "in": "query", "schema": { "type": "string", "enum": ["open", "closed"] } },
                            { "name": "limit", "in": "query", "required": true, "example": 10, "schema": { "type": "integer", "minimum": 1, "maximum": 100 } } ],
            "responses": { "200": { "description": "ok", "content": { "application/json": { "schema": { "type": "array", "items": { "$ref": "#/components/schemas/Payee" } } } } } }
          },
          "post": {
            "requestBody": { "content": { "application/json": { "schema": { "$ref": "#/components/schemas/NewPayee" } } } },
            "responses": { "201": { "description": "made", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Payee" } } } } }
          }
        }
      },
      "components": { "schemas": {
        "Payee": { "allOf": [ { "$ref": "#/components/schemas/Base" }, { "type": "object", "required": ["status", "bank"],
          "properties": {
            "status": { "type": "string", "enum": ["open", "closed"] },
            "nickname": { "type": "string", "nullable": true },
            "limit": { "type": "number" },
            "bank": { "type": "object", "required": ["sortCode"], "properties": { "sortCode": { "type": "string" }, "branch": { "type": "string" } } },
            "meta": { "type": "object", "required": ["v"], "properties": { "v": { "type": "integer" } } },
            "owner": { "allOf": [ { "$ref": "#/components/schemas/Base" } ] },
            "tier": { "type": "string", "enum": ["gold", "silver"] },
            "bad name": { "type": "string" }
          } } ] },
        "Base": { "type": "object", "required": ["id"], "properties": { "id": { "type": "integer" } } },
        "NewPayee": { "type": "object", "properties": {
          "nickname": { "type": "string", "maxLength": 5, "example": "Mum" },
          "amount": { "type": "number", "exclusiveMinimum": 0, "maximum": 500, "example": 10 },
          "kind": { "type": "string", "enum": ["person", "business"], "example": "person" },
          "opened": { "type": "string", "format": "date", "example": "2026-01-01" },
          "notify": { "type": "boolean", "example": true },
          "ref": { "type": "string", "minLength": 3, "maxLength": 10, "example": "abcd" }
        } }
      } }
    }
    """;

    private static ApiDocumentOperation Op(string method) => ApiDocument.Parse(Doc).Operations.Single(o => o.Method == method);

    [Fact]
    public void Each_field_carries_its_type_with_null_and_absent_only_where_the_schema_allows()
    {
        var rules = Op("POST").ResponseRules!.ToDictionary(r => r.Path, r => string.Join('|', r.Types));
        rules["id"].Should().Be("integer", "Base's required list is folded in through allOf");
        rules["status"].Should().Be("string");
        rules["nickname"].Should().Be("string|null|absent");
        rules["limit"].Should().Be("number|absent");
        rules["bank"].Should().Be("object");
        rules["bank.sortCode"].Should().Be("string", "required under a required parent");
        rules["bank.branch"].Should().Be("string|absent");
        rules["meta.v"].Should().Be("integer|absent", "required only under a parent that may itself be absent");
        rules.Should().NotContainKey("bad name");
        rules["owner"].Should().Be("object|absent", "a property built with allOf is an object");
        rules["owner.id"].Should().Be("integer|absent");
    }

    [Fact]
    public void A_required_string_enumeration_is_listed_and_an_array_answer_is_checked_as_an_array()
    {
        Op("POST").ResponseRules!.Single(r => r.Path == "status").Enum.Should().Equal("open", "closed");
        Op("POST").ResponseRules!.Single(r => r.Path == "tier").Enum.Should().BeNull("a field that may be absent cannot be required to match");
        Op("GET").ResponseRules!.Single().Should().Match<SchemaFieldRule>(r => r.Path == "$" && r.Types.Single() == "array");
    }

    [Fact]
    public void Each_body_constraint_is_broken_once_with_everything_else_as_the_example()
    {
        var v = Op("POST").Violations!;
        v.Select(x => (x.Field, x.Value)).Should().Contain(new[]
        {
            ("nickname", "\"xxxxxx\""), ("amount", "0"), ("amount", "500.01"), ("kind", "\"qanxt-not-in-the-list\""),
            ("opened", "\"31/02/2026\"")
        });
        v.Should().HaveCount(8, "the document states nine broken values and the cap is eight");
        var tooLong = v.First(x => x.Field == "nickname");
        tooLong.Body.Should().Contain("\"nickname\":\"xxxxxx\"").And.Contain("\"amount\":10").And.Contain("\"kind\":\"person\"");
        tooLong.Rule.Should().Be("at most 5 characters");
        v.Single(x => x.Field == "amount" && x.Value == "0").Rule.Should().Be("more than 0");
    }

    [Fact]
    public void Query_parameters_are_broken_in_the_address()
    {
        var v = Op("GET").Violations!;
        v.Should().Contain(x => x.Field == "status" && x.SamplePath == "/payees?limit=10&status=qanxt-not-in-the-list");
        v.Should().Contain(x => x.Field == "limit" && x.SamplePath == "/payees?limit=0", "the example value is replaced, not sent twice");
        v.Should().Contain(x => x.Field == "limit" && x.SamplePath == "/payees?limit=101");
        v.Should().Contain(x => x.Field == "limit" && x.Value == "qanxt-not-a-number");
    }

    [Fact]
    public void Each_violation_test_expects_a_refusal_and_passes_the_validator()
    {
        var policy = new BrowserActionPolicy(AllowScriptExecution: false, AllowXPathLocators: true, (string url, out string reason) => { reason = ""; return true; });
        foreach (var op in new[] { Op("GET"), Op("POST") })
            foreach (var t in ApiTestService.SchemaViolationTests(op, false))
            {
                t.Step.Request.FailOnErrorStatus.Should().BeFalse();
                t.Step.Assertions!.Single().Expected.Should().Be("400-499");
                ApiRequestValidator.Validate(t.Step.Request, policy).IsValid.Should().BeTrue(t.Name);
                ApiTestService.AssertionProblems(t.Step.Assertions!).Should().BeEmpty(t.Name);
            }
        ApiTestService.SchemaViolationTests(Op("POST"), false).Should().Contain(t => t.Name == "POST /payees refuses amount=500.01");
        ApiTestService.SchemaViolationTests(Op("GET"), false).Should().Contain(t => t.Step.Request.Path == "/payees?limit=101");
    }

    [Theory]
    [InlineData("string|null|absent", true)]
    [InlineData("integer", true)]
    [InlineData("int", false)]
    [InlineData("string|maybe", false)]
    public void Type_lists_are_checked_before_they_are_stored(string expected, bool valid)
        => ApiTestService.AssertionProblems(new[] { new ApiAssertionRequest(AssertionType.ResponseJsonPathType, expected, "id") })
            .Should().HaveCount(valid ? 0 : 1);

    [Fact]
    public void An_exclusive_bound_in_the_older_flag_form_is_read_as_exclusive()
    {
        var doc = Doc.Replace("\"exclusiveMinimum\": 0, \"maximum\": 500", "\"maximum\": 500, \"exclusiveMaximum\": true, \"minimum\": 2");
        var v = ApiDocument.Parse(doc).Operations.Single(o => o.Method == "POST").Violations!.Where(x => x.Field == "amount").ToList();
        v.Should().Contain(x => x.Value == "500" && x.Rule == "less than 500");
        v.Should().Contain(x => x.Value == "1.99" && x.Rule == "at least 2");
    }
}
