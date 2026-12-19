using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// The account a test signs in as, where it is not the primary one.
    ///
    /// Discovery records the account that alone reached a screen (20261214200000). Until now
    /// that screen got a named gap, because execution signed in as one identity, which is
    /// refused it. With this column the screen is designed normally and its tests run as the
    /// account that reached it.
    ///
    /// Written by hand: `dotnet ef` is not installed in this container, and the two attributes
    /// below are what make the class a migration at all.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261219200000_AddTestCaseRunAsAccount")]
    public partial class AddTestCaseRunAsAccount : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "run_as_account",
                table: "test_cases",
                type: "character varying(120)",
                maxLength: 120,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "run_as_account", table: "test_cases");
        }
    }
}
