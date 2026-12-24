using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// DAT-011, REG-014: figures a test recorded, to hold a later run to after a migration or upgrade.
    ///
    /// Written by hand: `dotnet ef` is not installed in this container, and the two attributes
    /// below are what make the class a migration at all.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261224190000_AddRecordedFigures")]
    public partial class AddRecordedFigures : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "recorded_figures",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    organization_id = table.Column<Guid>(type: "uuid", nullable: false),
                    test_case_id = table.Column<Guid>(type: "uuid", nullable: false),
                    name = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    values_json = table.Column<string>(type: "text", nullable: false),
                    recorded_in_execution_id = table.Column<Guid>(type: "uuid", nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_recorded_figures", x => x.id);
                });

            migrationBuilder.CreateIndex(
                name: "ix_recorded_figures_test_case_id_name",
                table: "recorded_figures",
                columns: new[] { "test_case_id", "name" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(name: "recorded_figures");
        }
    }
}
