using NyssaAI.Configuration.Client;
using NyssaAI.Configuration.CloudKeyVaults;
using NyssaAI.Configuration.CloudKeyVaults.Bitwarden;
using NyssaAI.Configuration.Contracts;
using NyssaAI.Results;

namespace NyssaAI.Configuration.Tests.CloudKeyVaults.Bitwarden;

public sealed class CloudKeyVaultBitwardenTests
{
    private const string ListResponseJson = """
        [
          {"id":"uuid-100","key":"db/password","value":"old-secret"},
          {"id":"uuid-200","slug":"api.token"}
        ]
        """;

    private const string GetResponseJson = """
        {"id":"uuid-100","key":"db/password","value":"resolved-db-secret"}
        """;

    [Fact]
    public async Task ReadAsync_ExistingSecretWithInlineValue_ReturnsValueFromListWithoutCallingSecretGet()
    {
        var calls = new List<(string Binary, IReadOnlyList<string> Args, IReadOnlyDictionary<string, string> Env)>();
        var settings = CreateOptions();
        var vault = new CloudKeyVaultBitwarden(
            settings,
            runner: (binary, args, env, _) =>
            {
                calls.Add((binary, args, env));
                var output = args[1] == "list" ? ListResponseJson : GetResponseJson;
                return ValueTask.FromResult(Result<string>.Success(output));
            });
        var pointer = ConfigurationPointer.Parse("bwsVault", "db/password").Value;

        var read = await vault.ReadAsync(pointer, TestContext.Current.CancellationToken);

        Assert.True(read.IsSuccess);
        Assert.Equal("old-secret", read.Value);
        var call = Assert.Single(calls);
        Assert.Equal(["secret", "list", "proj-123", "--output", "json"], call.Args);
        Assert.Equal("machine-token-abc", call.Env[CloudKeyVaultBitwarden.AccessTokenEnvironmentVariable]);
        Assert.Equal("org-456", call.Env[CloudKeyVaultBitwarden.OrganizationIdEnvironmentVariable]);
    }

    [Fact]
    public async Task ReadAsync_ExistingSecretWithoutInlineValue_FallsBackToSecretGetByUuid()
    {
        var calls = new List<(string Binary, IReadOnlyList<string> Args, IReadOnlyDictionary<string, string> Env)>();
        var settings = CreateOptions();
        var vault = new CloudKeyVaultBitwarden(
            settings,
            runner: (binary, args, env, _) =>
            {
                calls.Add((binary, args, env));
                var output = args[1] == "list" ? ListResponseJson : """{"id":"uuid-200","slug":"api.token","value":"resolved-api-token"}""";
                return ValueTask.FromResult(Result<string>.Success(output));
            });
        var pointer = ConfigurationPointer.Parse("bwsVault", "api/token").Value;

        var read = await vault.ReadAsync(pointer, TestContext.Current.CancellationToken);

        Assert.True(read.IsSuccess);
        Assert.Equal("resolved-api-token", read.Value);
        Assert.Equal(2, calls.Count);
        Assert.Equal(["secret", "list", "proj-123", "--output", "json"], calls[0].Args);
        Assert.Equal(["secret", "get", "uuid-200", "--output", "json"], calls[1].Args);
    }

    [Fact]
    public async Task CachingDecorator_PreWarmsSiblingSecretsAndEvictsOnWriteAndRemove()
    {
        var calls = 0;
        var currentSecret = "initial-db-secret";
        var settings = CreateOptions();
        var inner = new CloudKeyVaultBitwarden(
            settings,
            runner: (_, args, _, _) =>
            {
                calls++;
                if (args[1] == "list")
                {
                    return ValueTask.FromResult(Result<string>.Success(
                        $$"""[{"id":"uuid-100","key":"db/password","value":"{{currentSecret}}"},{"id":"uuid-101","key":"db/user","value":"postgres"}]"""));
                }
                return ValueTask.FromResult(Result<string>.Success(
                    $$"""{"id":"uuid-100","key":"db/password","value":"{{currentSecret}}"}"""));
            });
        var cached = new CloudKeyVaultCaching(inner, cacheTTLSeconds: 60, cache: new SecretCacheInMemory(), cacheScope: "bwsVault:bitwarden-secrets:proj-123");
        var pwPointer = ConfigurationPointer.Parse("bwsVault", "db/password").Value;
        var userPointer = ConfigurationPointer.Parse("bwsVault", "db/user").Value;

        var firstRead = await cached.ReadAsync(pwPointer, TestContext.Current.CancellationToken);
        var secondRead = await cached.ReadAsync(pwPointer, TestContext.Current.CancellationToken);
        var siblingRead = await cached.ReadAsync(userPointer, TestContext.Current.CancellationToken);

        Assert.Equal("initial-db-secret", firstRead.Value);
        Assert.Equal("initial-db-secret", secondRead.Value);
        Assert.Equal("postgres", siblingRead.Value);
        Assert.Equal(1, calls);

        currentSecret = "rotated-db-secret";
        var written = await cached.WriteAsync("db", "password", currentSecret, TestContext.Current.CancellationToken);
        Assert.True(written.IsSuccess);

        var callsBeforeAfterWriteRead = calls;
        var afterWriteRead = await cached.ReadAsync(pwPointer, TestContext.Current.CancellationToken);
        Assert.Equal("rotated-db-secret", afterWriteRead.Value);
        Assert.Equal(callsBeforeAfterWriteRead + 1, calls);
    }

    [Fact]
    public async Task ReadAsync_AbsentSecret_ReturnsSuccessWithNull()
    {
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, _, _, _) => ValueTask.FromResult(Result<string>.Success(ListResponseJson)));
        var pointer = ConfigurationPointer.Parse("bwsVault", "missing/key").Value;

        var read = await vault.ReadAsync(pointer, TestContext.Current.CancellationToken);

        Assert.True(read.IsSuccess);
        Assert.Null(read.Value);
    }

    [Fact]
    public async Task ReadAsync_EmptyProject404_TreatsProjectAsEmptyAndReturnsNull()
    {
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, _, _, _) => ValueTask.FromResult(Result<string>.Failure(
                CloudKeyVaultBitwarden.CommandFailed("bwsVault", "[404 Not Found] Resource not found."))));
        var pointer = ConfigurationPointer.Parse("bwsVault", "db/password").Value;

        var read = await vault.ReadAsync(pointer, TestContext.Current.CancellationToken);

        Assert.True(read.IsSuccess);
        Assert.Null(read.Value);
    }

    [Fact]
    public async Task WriteAsync_NewSecret_CreatesSecretScopedToProjectAndReturnsPointer()
    {
        var calls = new List<IReadOnlyList<string>>();
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, args, _, _) =>
            {
                calls.Add(args);
                var json = args[1] == "list" ? "[]" : """{"id":"uuid-new","key":"billing/stripeKey","value":"sk_live"}""";
                return ValueTask.FromResult(Result<string>.Success(json));
            });

        var written = await vault.WriteAsync("billing", "stripeKey", "sk_live", TestContext.Current.CancellationToken);

        Assert.True(written.IsSuccess);
        Assert.Equal("billing/stripeKey", written.Value.Value);
        Assert.Equal("bwsVault", written.Value.Provider);
        Assert.Equal(2, calls.Count);
        Assert.Equal(["secret", "create", "billing/stripeKey", "sk_live", "proj-123", "--output", "json"], calls[1]);
    }

    [Fact]
    public async Task WriteAsync_ExistingSecret_EditsExistingSecretByUuid()
    {
        var calls = new List<IReadOnlyList<string>>();
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, args, _, _) =>
            {
                calls.Add(args);
                return ValueTask.FromResult(Result<string>.Success(ListResponseJson));
            });

        var written = await vault.WriteAsync("db", "password", "rotated-secret", TestContext.Current.CancellationToken);

        Assert.True(written.IsSuccess);
        Assert.Equal("db/password", written.Value.Value);
        Assert.Equal(2, calls.Count);
        Assert.Equal(["secret", "edit", "uuid-100", "--value", "rotated-secret", "--output", "json"], calls[1]);
    }

    [Fact]
    public async Task WriteAsync_MissingProjectIdOnCreate_ReturnsValidationFailure()
    {
        var options = new VaultOptions { Name = "bwsVault", Kind = CloudKeyVaultFactoryBitwarden.DefaultKind };
        options.Secrets["accessToken"] = "machine-token";
        var vault = new CloudKeyVaultBitwarden(
            options,
            runner: (_, _, _, _) => ValueTask.FromResult(Result<string>.Success("[]")));

        var written = await vault.WriteAsync("db", "newKey", "val", TestContext.Current.CancellationToken);

        Assert.True(written.IsFailure);
        Assert.Equal(ErrorCategory.Validation, written.Errors[0].Category);
    }

    [Fact]
    public async Task RemoveAsync_ExistingSecret_DeletesByUuidAndReportsNoRetention()
    {
        var calls = new List<IReadOnlyList<string>>();
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, args, _, _) =>
            {
                calls.Add(args);
                return ValueTask.FromResult(Result<string>.Success(args[1] == "list" ? ListResponseJson : ""));
            });
        var pointer = ConfigurationPointer.Parse("bwsVault", "db/password").Value;

        var removed = await vault.RemoveAsync(pointer, TestContext.Current.CancellationToken);

        Assert.True(removed.IsSuccess);
        Assert.False(removed.Value.RemoteValueRemains);
        Assert.Equal(2, calls.Count);
        Assert.Equal(["secret", "delete", "uuid-100"], calls[1]);
    }

    [Fact]
    public void FactoryCreate_WithoutTokenOrCredential_ReturnsValidationFailure()
    {
        var factory = new CloudKeyVaultFactoryBitwarden();
        var options = new VaultOptions { Name = "bwsVault", Kind = CloudKeyVaultFactoryBitwarden.DefaultKind };

        var created = factory.Create(options, tokens: null);

        Assert.True(created.IsFailure);
        Assert.Equal(ErrorCategory.Validation, created.Errors[0].Category);
    }

    [Fact]
    public async Task ListSecretsAsync_BitwardenAndCaching_ReturnsSortedMetadataWithoutSecretValues()
    {
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, _, _, _) => ValueTask.FromResult(Result<string>.Success(
                """
                [
                  {"id":"uuid-200","slug":"zeta.token","projectId":"proj-override","value":"secret-z"},
                  {"id":"uuid-100","key":"db/password","value":"secret-a"}
                ]
                """)));
        var cached = new CloudKeyVaultCaching(vault, cacheTTLSeconds: 60);

        var listed = await cached.ListSecretsAsync(TestContext.Current.CancellationToken);

        Assert.True(listed.IsSuccess, listed.ToString());
        Assert.Equal(
            [
                new VaultSecretMetadata { Id = "uuid-100", Key = "db/password", ProjectId = "proj-123" },
                new VaultSecretMetadata { Id = "uuid-200", Key = "zeta.token", ProjectId = "proj-override" },
            ],
            listed.Value);
    }

    [Fact]
    public async Task RenameSecretAsync_ValidInputs_InvokesBwsSecretEditWithTrimmedKeyAndId()
    {
        var calls = new List<(string Binary, IReadOnlyList<string> Args, IReadOnlyDictionary<string, string> Env)>();
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (binary, args, env, _) =>
            {
                calls.Add((binary, args, env));
                return ValueTask.FromResult(Result<string>.Success(string.Empty));
            });

        var renamed = await vault.RenameSecretAsync("  uuid-100  ", "  new/secretKey  ", TestContext.Current.CancellationToken);

        Assert.True(renamed.IsSuccess, renamed.ToString());
        var call = Assert.Single(calls);
        Assert.Equal(["secret", "edit", "--key", "new/secretKey", "--output", "none", "uuid-100"], call.Args);
        Assert.Equal("machine-token-abc", call.Env[CloudKeyVaultBitwarden.AccessTokenEnvironmentVariable]);
    }

    [Theory]
    [InlineData("", "new/key")]
    [InlineData("   ", "new/key")]
    [InlineData("uuid\n100", "new/key")]
    [InlineData("uuid-100", "")]
    [InlineData("uuid-100", "   ")]
    [InlineData("uuid-100", "new\tkey")]
    public async Task RenameSecretAsync_BlankOrControlChars_ReturnsValidationFailureWithoutCallingRunner(
        string secretId,
        string newKey)
    {
        var runnerCalled = false;
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, _, _, _) =>
            {
                runnerCalled = true;
                return ValueTask.FromResult(Result<string>.Success(string.Empty));
            });

        var renamed = await vault.RenameSecretAsync(secretId, newKey, TestContext.Current.CancellationToken);

        Assert.True(renamed.IsFailure);
        Assert.Equal(ErrorCategory.Validation, renamed.Errors[0].Category);
        Assert.False(runnerCalled);
    }

    [Fact]
    public async Task DeleteSecretByIdAsync_ValidSecretId_InvokesBwsSecretDeleteAndReportsNoRetention()
    {
        var calls = new List<IReadOnlyList<string>>();
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, args, _, _) =>
            {
                calls.Add(args);
                return ValueTask.FromResult(Result<string>.Success(string.Empty));
            });

        var deleted = await vault.DeleteSecretByIdAsync("  uuid-100  ", TestContext.Current.CancellationToken);

        Assert.True(deleted.IsSuccess, deleted.ToString());
        Assert.False(deleted.Value.RemoteValueRemains);
        var args = Assert.Single(calls);
        Assert.Equal(["secret", "delete", "uuid-100"], args);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("uuid\r100")]
    public async Task DeleteSecretByIdAsync_BlankOrControlChars_ReturnsValidationFailureWithoutCallingRunner(
        string secretId)
    {
        var runnerCalled = false;
        var vault = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, _, _, _) =>
            {
                runnerCalled = true;
                return ValueTask.FromResult(Result<string>.Success(string.Empty));
            });

        var deleted = await vault.DeleteSecretByIdAsync(secretId, TestContext.Current.CancellationToken);

        Assert.True(deleted.IsFailure);
        Assert.Equal(ErrorCategory.Validation, deleted.Errors[0].Category);
        Assert.False(runnerCalled);
    }

    [Fact]
    public async Task CachingDecorator_RenameAndDeleteById_ClearsCacheOnSuccessAndPreservesOnFailure()
    {
        var ct = TestContext.Current.CancellationToken;
        var listCalls = 0;
        var failNextMutation = true;
        var inner = new CloudKeyVaultBitwarden(
            CreateOptions(),
            runner: (_, args, _, _) =>
            {
                if (args[1] == "list")
                {
                    listCalls++;
                    return ValueTask.FromResult(Result<string>.Success(
                        $$"""[{"id":"uuid-100","key":"db/password","value":"secret-v{{listCalls}}"}]"""));
                }

                if (failNextMutation)
                {
                    return ValueTask.FromResult(Result<string>.Failure(
                        CloudKeyVaultBitwarden.CommandFailed("bwsVault", "transient failure")));
                }

                return ValueTask.FromResult(Result<string>.Success(string.Empty));
            });
        var cached = new CloudKeyVaultCaching(inner, cacheTTLSeconds: 60, cache: new SecretCacheInMemory());
        var pointer = ConfigurationPointer.Parse("bwsVault", "db/password").Value;

        var r1 = await cached.ReadAsync(pointer, ct);
        Assert.Equal("secret-v1", r1.Value);
        Assert.Equal(1, listCalls);

        // Failed rename keeps cache intact
        var failedRename = await cached.RenameSecretAsync("uuid-100", "db/renamed", ct);
        Assert.True(failedRename.IsFailure);
        var r2 = await cached.ReadAsync(pointer, ct);
        Assert.Equal("secret-v1", r2.Value);
        Assert.Equal(1, listCalls);

        // Successful rename clears cache
        failNextMutation = false;
        var okRename = await cached.RenameSecretAsync("uuid-100", "db/renamed", ct);
        Assert.True(okRename.IsSuccess);
        var r3 = await cached.ReadAsync(pointer, ct);
        Assert.Equal("secret-v2", r3.Value);
        Assert.Equal(2, listCalls);

        // Failed delete-by-id keeps cache intact
        failNextMutation = true;
        var failedDelete = await cached.DeleteSecretByIdAsync("uuid-100", ct);
        Assert.True(failedDelete.IsFailure);
        var r4 = await cached.ReadAsync(pointer, ct);
        Assert.Equal("secret-v2", r4.Value);
        Assert.Equal(2, listCalls);

        // Successful delete-by-id clears cache
        failNextMutation = false;
        var okDelete = await cached.DeleteSecretByIdAsync("uuid-100", ct);
        Assert.True(okDelete.IsSuccess);
        Assert.False(okDelete.Value.RemoteValueRemains);
        var r5 = await cached.ReadAsync(pointer, ct);
        Assert.Equal("secret-v3", r5.Value);
        Assert.Equal(3, listCalls);
    }

    private static VaultOptions CreateOptions()
    {
        var options = new VaultOptions
        {
            Name = "bwsVault",
            Kind = CloudKeyVaultFactoryBitwarden.DefaultKind,
            Endpoint = new Uri("https://api.bitwarden.com"),
        };
        options.Settings["projectId"] = "proj-123";
        options.Settings["organizationId"] = "org-456";
        options.Secrets["accessToken"] = "machine-token-abc";
        return options;
    }
}
