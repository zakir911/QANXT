using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// The business domain a project's application belongs to (banking, logistics, ...), asked
    /// when the project is created. Null for projects created before it was asked.
    ///
    /// Written by hand: `dotnet ef` is not installed in this container, and the two attributes
    /// below are what make the class a migration at all.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261222120000_AddProjectDomain")]
    public partial class AddProjectDomain : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "domain",
                table: "projects",
                type: "character varying(40)",
                maxLength: 40,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "domain", table: "projects");
        }
    }
}
