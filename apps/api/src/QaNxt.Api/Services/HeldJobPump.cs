using QaNxt.Application.Abstractions;
using QaNxt.Application.Testing;

namespace QaNxt.Api.Services;

/// <summary>Runs <see cref="HeldJobDispatcher"/> every two seconds (defect 273). Two seconds is
/// well inside the half minute of work a run's window holds, so a lone run's workers never wait
/// on it.</summary>
public sealed class HeldJobPump : BackgroundService
{
    private readonly IServiceScopeFactory _scopes;
    private readonly DispatchWindow _window;
    private readonly ILogger<HeldJobPump> _logger;

    public HeldJobPump(IServiceScopeFactory scopes, DispatchWindow window, ILogger<HeldJobPump> logger)
    {
        _scopes = scopes;
        _window = window;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                using var scope = _scopes.CreateScope();
                var dispatcher = new HeldJobDispatcher(
                    scope.ServiceProvider.GetRequiredService<IQaNxtDbContext>(),
                    scope.ServiceProvider.GetRequiredService<IJobQueue>(),
                    scope.ServiceProvider.GetRequiredService<IHeldJobs>(),
                    _logger);
                await dispatcher.PumpAsync(_window, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception exception)
            {
                // A failed round must not stop the pump; held tests would wait for ever.
                _logger.LogError(exception, "Topping up held test runs failed");
            }
            await Task.Delay(TimeSpan.FromSeconds(2), stoppingToken);
        }
    }
}
