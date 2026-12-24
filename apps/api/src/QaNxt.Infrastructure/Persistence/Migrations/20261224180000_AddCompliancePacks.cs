using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// CMP-015: the compliance rule packs a project has chosen.
    ///
    /// Written by hand: `dotnet ef` is not installed in this container.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261224180000_AddCompliancePacks")]
    public partial class AddCompliancePacks : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
            => migrationBuilder.AddColumn<string>(name: "compliance_packs", table: "projects", type: "character varying(200)", maxLength: 200, nullable: true);

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
            => migrationBuilder.DropColumn(name: "compliance_packs", table: "projects");
    }
}
