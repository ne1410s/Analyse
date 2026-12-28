# Analyse

Analyse is an opinionated set of C# code-analysis defaults. Add one package to
each project you want to analyze:

```xml
<PackageReference Include="Analyse" Version="2.0.0" PrivateAssets="all" />
```

The package contains pinned Roslynator and StyleCop analyzers alongside the
analyzers provided by the .NET SDK. Consumers update **Analyse**, rather than
receiving separate NuGet update prompts for its bundled analyzers. The
third-party components and licenses remain visible in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Defaults

- Correctness, public XML documentation and practical style observations are
  generally warnings; less clear-cut preferences are suggestions. Compiler
  errors remain errors. A project that uses `TreatWarningsAsErrors` can still
  promote warnings to errors.
- Analyse supplies a production profile and selects its test profile when
  `IsTestProject` is `true`. The test profile relaxes documentation and several
  naming and design rules.
- File headers are not reported by default. No company name or `stylecop.json`
  is imposed on your project.
- Analyse enables XML documentation generation by default, including in test
  projects, but the test profile suppresses missing-public-documentation
  warnings. Set `GenerateDocumentationFile` to `false` in the project to opt
  out of generating XML documentation.
- Analyse does not set your language version or force all SDK rules on. The
  checked-in global configs specify the chosen overrides; other enabled
  analyzer and SDK defaults can still vary with your SDK. Suggestions may
  appear in the IDE without appearing in build output.

The package is intended for SDK-style C# projects using `PackageReference`.
Its integration tests exercise the .NET 8 and 10 target frameworks. Analyzer
execution depends on the compiler host as well as the target framework; older
SDKs and IDE hosts have not been verified by this project.

## Customize

For atypical test projects, select a profile explicitly:

```xml
<PropertyGroup>
  <AnalyseProfile>Test</AnalyseProfile>
  <!-- Or: <AnalyseProfile>Production</AnalyseProfile> -->
</PropertyGroup>
```

Set individual diagnostic severities in your project's `.editorconfig`:

```ini
root = true

[*.cs]
dotnet_diagnostic.RCS1214.severity = suggestion
dotnet_diagnostic.CS1591.severity = none
```

For example, to require a StyleCop file header, set
`dotnet_diagnostic.SA1633.severity = warning` in that section. Its default is
`silent`, so it produces no visible warning but can be enabled per file.
StyleCop settings can also be added to `.editorconfig`, for example
`stylecop.documentation.companyName = Your company`. See the
[StyleCop configuration reference](https://github.com/DotNetAnalyzers/StyleCopAnalyzers/blob/1.3.180/documentation/Configuration.md).
Alternatively, create your own `stylecop.json` and provide its path relative to
the project:

```xml
<PropertyGroup>
  <AnalyseStyleCopSettings>stylecop.json</AnalyseStyleCopSettings>
</PropertyGroup>
```

For example, the file can contain
`{"settings":{"documentationRules":{"companyName":"Your company"}}}`.
Alternatively, include your file as an `AdditionalFiles` item yourself, but
do not use both methods for the same file.

## Migrating from 1.x

Replace `Analyse.4Tests` with `Analyse` in test projects; the test profile is
selected automatically for projects using `Microsoft.NET.Test.Sdk`. Set
`AnalyseProfile` explicitly if another test framework does not set
`IsTestProject`. Remove old workarounds that remove Analyse's bundled
`stylecop.json`; v2 no longer provides one.

Do not reference `Analyse.4Tests`, `Roslynator.Analyzers`, or
`StyleCop.Analyzers` directly in the same project as Analyse v2: the old test
package conflicts with the new profile, and the others duplicate bundled
analyzers. The build reports an error for these direct combinations.

v2 removes the floating Sonar, Roslynator CodeAnalysis and Roslynator
Formatting packages, the `AnalysisMode=all` and `LangVersion=latest`
overrides, and the old error-level style/documentation rules. Sonar's current
package has a separate source-available license; if you need Sonar rules,
evaluate its terms and add it separately. Existing `Analyse.4Tests` 1.x
releases remain available for projects that cannot yet migrate.

## Maintenance

Bundled versions are declared in `source/Analyse/Analyse.csproj`. When
updating either analyzer, review its license and packaged assets, run the
consumer tests, compare diagnostic changes, and describe user-visible changes
in the release notes. The currently bundled versions are Roslynator.Analyzers
5.1.1 and StyleCop.Analyzers 1.3.180. The StyleCop upgrade adds modern C#
support and may produce new warnings; SA1315 is a suggestion and SA1317 is
silent by default. Both can be configured in `.editorconfig`.

Run the integration tests with `node --test tests/test_package.js`; they pack
Analyse and restore temporary consumer projects from a local feed. Building
the package requires the .NET SDK and restoring its pinned build-time
dependencies.

### CI and releases

The single GitHub Actions workflow builds and runs .NET and packaged-consumer
tests on Windows and Linux for every branch push and pull request. Successful
pushes to `main` receive a `v<VersionPrefix>-pre.<run number>` tag. A published
GitHub Release runs the checks again on its tagged commit before publishing
its package to nuget.org. A prerelease tag must use that generated format and
be marked as a prerelease; a stable release uses `v<VersionPrefix>` and must
not be marked as a prerelease. The tagged commit must be in `main` history,
and its project version must match the tag.

Configure nuget.org trusted publishing for this repository and the `main.yml`
workflow, and set the `NUGET_USER` GitHub Actions repository variable to the
nuget.org username that owns the trusted publishing policy (not an email
address). The workflow exchanges a GitHub OIDC token for a short-lived NuGet
API key; no long-lived API key secret is required. If the NuGet policy specifies
an environment, it must also match the publish job's GitHub environment.

The workflow's `GITHUB_TOKEN` also needs permission to create tags and push to
`main`; branch protection must permit that push. After a successful stable
NuGet publish, the workflow increments the patch version on `main`. Prereleases
do not increment it. To change the major or minor version, update
`VersionPrefix` explicitly before tagging the release.

If publishing succeeds but the version commit fails (for example, because
`main` changed or branch protection rejects the push), the workflow fails
and reports that the version must be updated manually. NuGet versions are
immutable: check nuget.org before retrying a failed publish; an existing
version is not silently skipped.
