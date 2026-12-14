using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// Which account reached a screen, where only one did.
    ///
    /// Discovery maps the application as more than one account and the crawler had been setting
    /// this on the page it emitted, with the exploration log printing "each is recorded with
    /// that account against it" — while it reached no contract, no column and no consumer. The
    /// same false log line as defect 98, and the measured cost was 71 failures on one target:
    /// nine screens reached only as a teller or a supervisor got full page suites, which the
    /// runner then executed as the primary customer, who is refused them.
    ///
    /// Written by hand rather than scaffolded, because `dotnet ef` is not installed in this
    /// container. The two attributes below are what make a class a migration; without them
    /// `Database.Migrate()` reports the database up to date and creates nothing.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261214200000_AddPageReachedAsAccount")]
    public partial class AddPageReachedAsAccount : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "reached_as_account",
                table: "application_pages",
                type: "character varying(120)",
                maxLength: 120,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "reached_as_account", table: "application_pages");
        }
    }
}
