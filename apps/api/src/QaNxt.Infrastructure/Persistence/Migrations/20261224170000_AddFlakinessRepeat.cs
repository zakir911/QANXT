using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// REG-006: a run may repeat each failure once to judge whether it is flaky, and the repeat
    /// is marked so its pass cannot count as the test's pass.
    ///
    /// Written by hand: `dotnet ef` is not installed in this container.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261224170000_AddFlakinessRepeat")]
    public partial class AddFlakinessRepeat : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(name: "repeat_failures_to_judge_flakiness", table: "test_runs", type: "boolean", nullable: false, defaultValue: false);
            migrationBuilder.AddColumn<bool>(name: "is_flakiness_check", table: "test_executions", type: "boolean", nullable: false, defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "repeat_failures_to_judge_flakiness", table: "test_runs");
            migrationBuilder.DropColumn(name: "is_flakiness_check", table: "test_executions");
        }
    }
}
