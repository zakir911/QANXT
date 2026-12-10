using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// The two halves of an authorization fact a screen can state.
    ///
    /// `api_endpoints.triggered_by_control_name` and `.._page`: the control whose press this
    /// address was first seen after, which on a JavaScript handler appears nowhere in the
    /// markup. `application_pages.controls_offered_by_account_json`: which named controls each
    /// account was shown there.
    ///
    /// Together they are the rule `authz.vertical` wrote down long before anything supplied it
    /// — a control the privileged account is shown and the lesser one is not is the application
    /// declaring the route restricted. Written by hand rather than scaffolded: `dotnet ef` is
    /// not installed in this container, and migrations are applied at startup by MigrateAsync,
    /// which reads these classes rather than regenerating them.
    /// </summary>
    // These two attributes are what makes a class a migration, and they are the thing a
    // hand-written one is missing: scaffolded migrations get them from their generated
    // `.Designer.cs` partial. Without them `Database.Migrate()` logged "No migrations were
    // applied. The database is already up to date" and the columns simply were not there —
    // a silent no-op rather than an error, which is the worst way for this to fail.
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261210110000_AddControlOfferedEvidence")]
    public partial class AddControlOfferedEvidence : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "triggered_by_control_name",
                table: "api_endpoints",
                type: "character varying(120)",
                maxLength: 120,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "triggered_by_control_page",
                table: "api_endpoints",
                type: "character varying(2048)",
                maxLength: 2048,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "controls_offered_by_account_json",
                table: "application_pages",
                type: "character varying(8000)",
                maxLength: 8000,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "triggered_by_control_name", table: "api_endpoints");
            migrationBuilder.DropColumn(name: "triggered_by_control_page", table: "api_endpoints");
            migrationBuilder.DropColumn(name: "controls_offered_by_account_json", table: "application_pages");
        }
    }
}
