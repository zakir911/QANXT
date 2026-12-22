using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// Whether a run stops when a critical smoke test fails (SMK-017). Off for every existing run.
    ///
    /// Written by hand: `dotnet ef` is not installed in this container, and the two attributes
    /// below are what make the class a migration at all.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261222140000_AddRunStopOnSmokeFailure")]
    public partial class AddRunStopOnSmokeFailure : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "stop_on_smoke_failure",
                table: "test_runs",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "stop_on_smoke_failure", table: "test_runs");
        }
    }
}
