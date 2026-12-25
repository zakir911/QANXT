using System.Text;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>TSC-024: a user's own data set, brought as a file and validated before it is saved.</summary>
public class TestDataFileTests
{
    private static readonly Guid OrgId = Guid.NewGuid();
    private static byte[] Bytes(string text) => Encoding.UTF8.GetBytes(text);

    [Fact]
    public void A_csv_with_kind_and_sensitive_columns_reads_every_field()
    {
        var (fields, problems) = TestDataFile.Parse("customers.csv", Bytes(
            "Key,Value,Kind,Sensitive\ncustomer,\"Ada, Lovelace\",,\npostcode,SW1A 1AA,static,yes\nemail,email,generated,no\npass,${secret:pass},secretReference,true\n\n"));

        problems.Should().BeEmpty();
        fields.Should().BeEquivalentTo(new[]
        {
            new TestDataFieldRequest("customer", TestDataKind.Static, "Ada, Lovelace", null, null, false),
            new TestDataFieldRequest("postcode", TestDataKind.Static, "SW1A 1AA", null, null, true),
            new TestDataFieldRequest("email", TestDataKind.Generated, null, "email", null, false),
            new TestDataFieldRequest("pass", TestDataKind.SecretReference, "${secret:pass}", null, null, true),
        }, o => o.WithStrictOrdering());
    }

    [Fact]
    public void Each_bad_row_is_named_and_nothing_is_taken_from_a_file_with_one()
    {
        var (_, problems) = TestDataFile.Parse("data.csv", Bytes("key,value,kind,sensitive\na,1,,\n,2,,\nc,3,sometimes,\nd,4,,maybe\n"));

        problems.Should().Equal(
            "Row 3: the key is empty.",
            "Row 4 (\"c\"): kind \"sometimes\" is not one of static, generated, random, seededRandom, secretReference, environmentSpecific.",
            "Row 5 (\"d\"): sensitive must be true or false, not \"maybe\".");
    }

    [Theory]
    [InlineData("data.csv", "name,amount\nx,1\n", "The first row must name the columns")]
    [InlineData("data.pdf", "key,value\n", "is not a CSV, TSV, Excel (.xlsx) or JSON file")]
    [InlineData("data.json", "[1,2]", "one object of key to value")]
    [InlineData("data.json", "{\"a\": ", "could not be read")]
    [InlineData("data.csv", "", "The file is empty.")]
    public void A_file_of_the_wrong_shape_is_refused_saying_why(string name, string text, string expected)
        => TestDataFile.Parse(name, Bytes(text)).Problems.Should().ContainSingle().Which.Should().Contain(expected);

    [Fact]
    public void A_json_object_reads_text_numbers_and_booleans_and_refuses_nesting()
    {
        var (fields, problems) = TestDataFile.Parse("d.json", Bytes("{\"customer\":\"Ada\",\"amount\":12.50,\"vip\":true,\"address\":{\"city\":\"x\"}}"));
        fields.Select(f => (f.Key, f.Value)).Should().Equal(("customer", "Ada"), ("amount", "12.50"), ("vip", "true"));
        problems.Should().Equal("\"address\": the value must be text, a number or true/false.");
    }

    [Fact]
    public void A_tsv_and_an_oversized_file_are_handled()
    {
        TestDataFile.Parse("d.tsv", Bytes("key\tvalue\na\tb, c\n")).Fields.Single().Value.Should().Be("b, c");
        TestDataFile.Parse("d.csv", new byte[TestDataFile.MaxBytes + 1]).Problems.Single().Should().Contain("limited to 1024 KB");
        var many = "key,value\n" + string.Concat(Enumerable.Range(0, TestDataFile.MaxFields + 1).Select(i => $"k{i},v\n"));
        TestDataFile.Parse("d.csv", Bytes(many)).Problems.Should().ContainSingle().Which.Should().Contain("at most 500");
    }

    private sealed class Tenant : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId => OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) { }
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }
    private sealed class Clock : IClock { public DateTimeOffset UtcNow => new(2026, 12, 25, 12, 0, 0, TimeSpan.Zero); }
    private sealed class User : ICurrentUser
    {
        public Guid? UserId => Guid.Empty; public Guid? OrganizationId => OrgId; public string? Email => "a@b.test";
        public bool IsAuthenticated => true; public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true; public string? CorrelationId => null;
    }

    private static (TestDataService Service, QaNxtDbContext Db, Guid ProjectId) Service()
    {
        var tenant = new Tenant();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString()).Options, tenant, new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "P", Key = "P" };
        using (tenant.EnterSystemContext("seed")) { db.Projects.Add(project); db.SaveChanges(); }
        return (new TestDataService(db, new User(), new Clock(), NullLogger<TestDataService>.Instance), db, project.Id);
    }

    [Fact]
    public async Task An_imported_file_is_saved_whole_and_a_literal_password_in_one_is_refused_as_on_the_form()
    {
        var (service, db, projectId) = Service();

        var saved = await service.ImportAsync(projectId, "", "customers.csv", Bytes("key,value\ncustomer,Ada\npostcode,SW1A 1AA\n"));
        saved.IsSuccess.Should().BeTrue();
        saved.Value!.Name.Should().Be("customers");
        saved.Value.Description.Should().Be("Imported from customers.csv.");
        saved.Value.Fields.Select(f => f.Key).Should().BeEquivalentTo("customer", "postcode");

        var refused = await service.ImportAsync(projectId, "with secret", "s.csv", Bytes("key,value\ncustomer,Ada\npassword,hunter2\n"));
        refused.IsSuccess.Should().BeFalse();
        refused.Error!.Message.Should().Contain("\"password\" looks like a credential");
        db.TestDataSets.Count().Should().Be(1, "a refused file saves nothing");

        var badRow = await service.ImportAsync(projectId, "bad", "b.csv", Bytes("key,value\n,1\n"));
        badRow.Error!.Message.Should().Contain("Row 2: the key is empty.");
    }
}
