using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Projects;

public sealed record EnvironmentSecretNames(Guid EnvironmentId, IReadOnlyList<string> Names);

public sealed record SetEnvironmentSecretRequest(string Value);

public interface IEnvironmentSecretService
{
    Task<Result<EnvironmentSecretNames>> ListAsync(Guid environmentId, CancellationToken ct = default);
    Task<Result<EnvironmentSecretNames>> SetAsync(Guid environmentId, string name, SetEnvironmentSecretRequest request, CancellationToken ct = default);
    Task<Result<EnvironmentSecretNames>> RemoveAsync(Guid environmentId, string name, CancellationToken ct = default);
}

/// <summary>
/// The secrets a test names as <c>${secret:name}</c>: a webhook's signing key, an API key.
/// </summary>
/// <remarks>
/// A run has always read them, encrypted, from the environment. Nothing could write them, so a
/// test that named one failed with "not configured for this environment" and there was no way
/// to configure it. A value goes in and never comes out: only the names are ever returned, and
/// the audit trail records that a secret was set, never what to.
/// </remarks>
public sealed class EnvironmentSecretService : IEnvironmentSecretService
{
    /// <summary>The names a worker can reference, and nothing a sign-in already supplies.</summary>
    private static readonly Regex Name = new("^[A-Za-z0-9_.-]{1,100}$", RegexOptions.CultureInvariant);
    private static readonly string[] Reserved = { "app_username", "app_password" };

    private readonly IQaNxtDbContext _db;
    private readonly ISecretProtector _protector;
    private readonly IAuditLogger _audit;
    private readonly IClock _clock;

    public EnvironmentSecretService(IQaNxtDbContext db, ISecretProtector protector, IAuditLogger audit, IClock clock)
    {
        _db = db; _protector = protector; _audit = audit; _clock = clock;
    }

    public async Task<Result<EnvironmentSecretNames>> ListAsync(Guid environmentId, CancellationToken ct = default)
    {
        var environment = await _db.Environments.AsNoTracking().FirstOrDefaultAsync(e => e.Id == environmentId, ct);
        if (environment is null) return Result<EnvironmentSecretNames>.Failure(Error.NotFound("The environment"));
        var read = Read(environment.EncryptedSecretsJson);
        return read.IsSuccess ? Names(environmentId, read.Value!) : Result<EnvironmentSecretNames>.Failure(read.Error!);
    }

    public async Task<Result<EnvironmentSecretNames>> SetAsync(Guid environmentId, string name, SetEnvironmentSecretRequest request, CancellationToken ct = default)
    {
        if (!Name.IsMatch(name ?? ""))
            return Result<EnvironmentSecretNames>.Failure(Error.Validation("A secret's name is letters, digits, '_', '-' and '.', as a test writes it in ${secret:name}."));
        if (Reserved.Contains(name, StringComparer.OrdinalIgnoreCase))
            return Result<EnvironmentSecretNames>.Failure(Error.Validation($"'{name}' is supplied from the application's sign-in credentials and cannot be set here."));
        if (string.IsNullOrEmpty(request.Value) || request.Value.Length > 8192)
            return Result<EnvironmentSecretNames>.Failure(Error.Validation("A secret's value is between 1 and 8192 characters."));
        return await ChangeAsync(environmentId, values => values[name!] = request.Value, $"Secret '{name}' set", ct);
    }

    public async Task<Result<EnvironmentSecretNames>> RemoveAsync(Guid environmentId, string name, CancellationToken ct = default)
        => await ChangeAsync(environmentId, values =>
        {
            if (!values.Remove(name)) throw new KeyNotFoundException();
        }, $"Secret '{name}' removed", ct);

    private async Task<Result<EnvironmentSecretNames>> ChangeAsync(Guid environmentId, Action<Dictionary<string, string>> change, string what, CancellationToken ct)
    {
        var environment = await _db.Environments.FirstOrDefaultAsync(e => e.Id == environmentId, ct);
        if (environment is null) return Result<EnvironmentSecretNames>.Failure(Error.NotFound("The environment"));
        var read = Read(environment.EncryptedSecretsJson);
        if (!read.IsSuccess) return Result<EnvironmentSecretNames>.Failure(read.Error!);
        var values = read.Value!;
        try { change(values); }
        catch (KeyNotFoundException) { return Result<EnvironmentSecretNames>.Failure(Error.NotFound("That secret")); }

        environment.EncryptedSecretsJson = values.Count == 0 ? null : _protector.Protect(JsonSerializer.Serialize(values));
        environment.UpdatedAt = _clock.UtcNow;
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.SecretConfigured, nameof(Domain.Projects.Environment), environment.Id,
            $"{what} on environment '{environment.Name}'.", projectId: environment.ProjectId, ct: ct);
        return Names(environmentId, values);
    }

    /// <summary>What is stored, or a refusal when it cannot be read: overwriting secrets that
    /// could not be decrypted would destroy them silently.</summary>
    private Result<Dictionary<string, string>> Read(string? encrypted)
    {
        if (string.IsNullOrEmpty(encrypted)) return Result<Dictionary<string, string>>.Success(new(StringComparer.Ordinal));
        if (!_protector.TryUnprotect(encrypted, out var json))
            return Result<Dictionary<string, string>>.Failure(Error.Conflict("secrets.unreadable", "The environment's stored secrets cannot be decrypted with the current key, so they were left as they are."));
        try
        {
            var values = JsonSerializer.Deserialize<Dictionary<string, string>>(json) ?? new();
            return Result<Dictionary<string, string>>.Success(new(values, StringComparer.Ordinal));
        }
        catch (JsonException)
        {
            return Result<Dictionary<string, string>>.Failure(Error.Conflict("secrets.unreadable", "The environment's stored secrets are malformed, so they were left as they are."));
        }
    }

    private static Result<EnvironmentSecretNames> Names(Guid id, Dictionary<string, string> values)
        => Result<EnvironmentSecretNames>.Success(new(id, values.Keys.OrderBy(k => k, StringComparer.Ordinal).ToList()));
}
