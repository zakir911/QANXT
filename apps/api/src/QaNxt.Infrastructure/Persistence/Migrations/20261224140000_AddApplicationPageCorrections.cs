using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// A person's corrections to the discovered map (TSC-005): a page's name, and whether it was
    /// taken off the map, when, by whom and why.
    ///
    /// Written by hand: `dotnet ef` is not installed in this container, and the two attributes
    /// below are what make the class a migration at all.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261224140000_AddApplicationPageCorrections")]
    public partial class AddApplicationPageCorrections : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(name: "display_name", table: "application_pages", type: "character varying(200)", maxLength: 200, nullable: true);
            migrationBuilder.AddColumn<DateTimeOffset>(name: "removed_at", table: "application_pages", type: "timestamp with time zone", nullable: true);
            migrationBuilder.AddColumn<Guid>(name: "removed_by_user_id", table: "application_pages", type: "uuid", nullable: true);
            migrationBuilder.AddColumn<string>(name: "removed_reason", table: "application_pages", type: "character varying(500)", maxLength: 500, nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "display_name", table: "application_pages");
            migrationBuilder.DropColumn(name: "removed_at", table: "application_pages");
            migrationBuilder.DropColumn(name: "removed_by_user_id", table: "application_pages");
            migrationBuilder.DropColumn(name: "removed_reason", table: "application_pages");
        }
    }
}
