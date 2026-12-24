using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// How many pages of one route shape discovery maps (TSC-054). 3 for every existing
    /// application, which is what the crawl always used; 0 maps every page.
    ///
    /// Written by hand: `dotnet ef` is not installed in this container, and the two attributes
    /// below are what make the class a migration at all.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261224130000_AddApplicationPagesPerRouteShape")]
    public partial class AddApplicationPagesPerRouteShape : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "pages_per_route_shape",
                table: "applications",
                type: "integer",
                nullable: false,
                defaultValue: 3);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "pages_per_route_shape", table: "applications");
        }
    }
}
