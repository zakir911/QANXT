using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using QaNxt.Infrastructure.Persistence;

#nullable disable

namespace QaNxt.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// The job queue's id for an execution's job. Until now the id the queue returned was
    /// discarded, so a cancelled or reaped run's queued tests could not be taken off the queue;
    /// a worker claimed each and was refused (defect 232). With it they are removed.
    ///
    /// Written by hand: `dotnet ef` is not installed in this container, and the two attributes
    /// below are what make the class a migration at all.
    /// </summary>
    [DbContext(typeof(QaNxtDbContext))]
    [Migration("20261221140000_AddExecutionQueueMessageId")]
    public partial class AddExecutionQueueMessageId : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "queue_message_id",
                table: "test_executions",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(name: "queue_message_id", table: "test_executions");
        }
    }
}
