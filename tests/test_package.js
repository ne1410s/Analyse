const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");
const zlib = require("node:zlib");

const root = path.resolve(__dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "analyse-package-tests-"));
const feed = path.join(temp, "feed");
const consumerEnv = { ...process.env, NUGET_PACKAGES: path.join(temp, "packages") };
const version = `2.0.0-test.${Date.now()}`;
if (process.env.ANALYSE_TEST_SDK) {
    fs.writeFileSync(path.join(temp, "global.json"),
        JSON.stringify({ sdk: { version: process.env.ANALYSE_TEST_SDK, rollForward: "disable" } }));
}
const source = `namespace Example;
public class Example
{
    public int Value()
    {
        int value = 42;
        return value;
    }

    public string Message() => $"hello";
}
`;

function run(...args) {
    const result = spawnSync("dotnet", args, {
        cwd: temp, encoding: "utf8", env: args[0] === "pack" ? process.env : consumerEnv,
    });
    const output = (result.stdout || "") + (result.stderr || "");
    assert.equal(result.status, 0, `dotnet ${args.join(" ")}\n${output}`);
    return output;
}

function project(name, { properties = "", references = "", editorconfig = "", code = source,
    packageAttributes = `Version="${version}" PrivateAssets="all"` } = {}) {
    const directory = path.join(temp, name);
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, `${name}.csproj`), `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net10.0</TargetFramework>${properties}</PropertyGroup>
  <ItemGroup><PackageReference Include="Analyse" ${packageAttributes} />${references}</ItemGroup>
</Project>`);
    fs.writeFileSync(path.join(directory, "Example.cs"), code);
    if (editorconfig) fs.writeFileSync(path.join(directory, ".editorconfig"), editorconfig);
    return directory;
}

function restore(directory) {
    const config = path.join(temp, "NuGet.Config");
    if (!fs.existsSync(config)) {
        fs.writeFileSync(config, `<configuration><packageSources><clear />
  <add key="local" value="${feed.replace(/&/g, "&amp;")}" />
  <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
</packageSources></configuration>`);
    }
    run("restore", directory, "--configfile", config, "-p:NuGetAudit=false");
}

function build(directory) {
    restore(directory);
    return run("build", directory, "--no-restore", "-v:minimal");
}

function packageContents(file) {
    const bytes = fs.readFileSync(file);
    const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    assert.notEqual(end, -1, "ZIP central directory not found");
    let offset = bytes.readUInt32LE(end + 16);
    const count = bytes.readUInt16LE(end + 10);
    const entries = new Map();
    for (let i = 0; i < count; i++) {
        assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
        const method = bytes.readUInt16LE(offset + 10);
        const compressedSize = bytes.readUInt32LE(offset + 20);
        const nameLength = bytes.readUInt16LE(offset + 28);
        const extraLength = bytes.readUInt16LE(offset + 30);
        const commentLength = bytes.readUInt16LE(offset + 32);
        const localOffset = bytes.readUInt32LE(offset + 42);
        const name = bytes.toString("utf8", offset + 46, offset + 46 + nameLength);
        const start = localOffset + 30 + bytes.readUInt16LE(localOffset + 26) +
            bytes.readUInt16LE(localOffset + 28);
        const compressed = bytes.subarray(start, start + compressedSize);
        assert.ok(method === 0 || method === 8, `Unsupported ZIP method ${method}`);
        entries.set(name, method === 8 ? zlib.inflateRawSync(compressed) : compressed);
        offset += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

after(() => {
    if (process.env.ANALYSE_KEEP_TEST_FILES) console.log(`Test files: ${temp}`);
    else fs.rmSync(temp, { recursive: true, force: true });
});

test("pack and inspect upstream assets and dependency graph", () => {
    run("pack", path.join(root, "source", "Analyse", "Analyse.csproj"), "-c", "Release",
        "-o", feed, `-p:PackageVersion=${version}`, "-p:NuGetAudit=false");
    const entries = packageContents(path.join(feed, `Analyse.${version}.nupkg`));
    for (const name of [
        "analyzers/dotnet/cs/StyleCop.Analyzers.dll",
        "analyzers/dotnet/roslyn4.7/cs/Roslynator.CSharp.Analyzers.dll",
        "licenses/LICENSE", "licenses/THIRD-PARTY-NOTICES.txt", "APACHE-2.0.txt", "THIRD-PARTY-NOTICES.md",
    ]) assert.ok(entries.has(name), name);
    assert.match(entries.get("licenses/LICENSE").toString(), /MIT License/);
    assert.match(entries.get("THIRD-PARTY-NOTICES.md").toString(), /StyleCop\.Analyzers 1\.3\.180/);
    const manifest = entries.get("Analyse.nuspec").toString();
    assert.doesNotMatch(manifest, /id="(Roslynator\.Analyzers|StyleCop\.Analyzers|SonarAnalyzer\.CSharp)"/);
});

test("production diagnostics and dependency graph", () => {
    const directory = project("Production");
    const output = build(directory);
    assert.match(output, /warning CS1591/);
    assert.match(output, /warning RCS1214/);
    assert.doesNotMatch(output, /SA1633|AD0001|CS8032/);
    const assets = JSON.parse(fs.readFileSync(path.join(directory, "obj", "project.assets.json")));
    assert.ok(!Object.keys(assets.libraries).some(k => /^(Roslynator\.|StyleCop\.|SonarAnalyzer\.)/.test(k)));
});

test("test SDK detection and explicit profile overrides", () => {
    const references = '<PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.14.1" />';
    assert.doesNotMatch(build(project("DetectedTest", { references })), /CS1591/);
    assert.match(build(project("ForcedProduction", {
        references, properties: "<AnalyseProfile>Production</AnalyseProfile>",
    })), /warning CS1591/);
    assert.doesNotMatch(build(project("ForcedTest", {
        properties: "<AnalyseProfile>Test</AnalyseProfile>",
    })), /CS1591/);
});

test("consumer documentation and editorconfig settings override defaults", () => {
    const output = build(project("Overrides", {
        properties: "<GenerateDocumentationFile>false</GenerateDocumentationFile>",
        editorconfig: "root = true\n[*.cs]\ndotnet_diagnostic.RCS1214.severity = none\n",
    }));
    assert.doesNotMatch(output, /CS1591|RCS1214|SA0001/);
});

test("file headers can be enabled", () => {
    const output = build(project("Headers", {
        editorconfig: "root = true\n[*.cs]\ndotnet_diagnostic.SA1633.severity = warning\n",
    }));
    assert.match(output, /warning SA1633/);
});

test("existing copyright comments do not require a company-specific header", () => {
    const directory = project("ExistingHeader", {
        code: "// Copyright (c) Another Company\n" + source,
    });
    assert.doesNotMatch(build(directory), /warning SA163[3-9]/);
});

test("user-owned StyleCop settings are included exactly once", () => {
    const directory = project("StyleCopSettings", {
        properties: "<AnalyseStyleCopSettings>stylecop.json</AnalyseStyleCopSettings>",
    });
    fs.writeFileSync(path.join(directory, "stylecop.json"),
        '{"settings":{"documentationRules":{"companyName":"Example"}}}');
    build(directory);
    const result = JSON.parse(run("msbuild", directory, "-getItem:AdditionalFiles"));
    assert.equal(result.Items.AdditionalFiles.filter(x => x.Identity === "stylecop.json").length, 1);
});

test("new StyleCop rules respect Analyse defaults and consumer overrides", () => {
    const code = `namespace Example;
public interface IExample { void Run(int value); }
public record Example : IExample
{
    public void Run(int different) { }
    public int Caf\u00e9(bool condition) => condition ? 1 :
        2;
}
`;
    const defaults = build(project("NewRules", { code }));
    assert.match(defaults, /warning SA1143/);
    assert.doesNotMatch(defaults, /warning SA1315|warning SA1317|AD0001|CS8032/);
    const overrides = build(project("NewRulesOverride", {
        code,
        editorconfig: "root = true\n[*.cs]\ndotnet_diagnostic.SA1315.severity = warning\ndotnet_diagnostic.SA1317.severity = warning\n",
    }));
    assert.match(overrides, /warning SA1315/);
    assert.match(overrides, /warning SA1317/);
});

test("new documentation rules report duplicate summaries and escaped generic brackets", () => {
    const code = `namespace Example;
/// <summary>First summary.</summary>
public partial class Example<T> { }
/// <summary>Second summary. See <see cref="System.Collections.Generic.List&lt;T&gt;"/>.</summary>
public partial class Example<T> { }
`;
    const output = build(project("DocumentationRules", { code }));
    assert.match(output, /warning SA1653/);
    assert.match(output, /warning SA1654/);
    assert.doesNotMatch(output, /AD0001|CS8032/);
});

test("StyleCop company name is configurable through editorconfig", () => {
    const code = `// <copyright file="Example.cs" company="Other Company">
// Copyright Other Company
// </copyright>
${source}`;
    const editorconfig = "root = true\n[*.cs]\nstylecop.documentation.companyName = Example Company\ndotnet_diagnostic.SA1641.severity = warning\n";
    const directory = project("EditorConfigCompany", { code, editorconfig });
    assert.match(build(directory), /warning SA1641/);
    const matching = project("EditorConfigCompanyMatch", {
        code: code.replaceAll("Other Company", "Example Company"), editorconfig,
    });
    assert.doesNotMatch(build(matching), /SA1641/);
});

test("invalid settings and duplicate direct analyzer references fail clearly", () => {
    for (const [name, options, expected] of [
        ["BadProfile", { properties: "<AnalyseProfile>Unknown</AnalyseProfile>" }, /AnalyseProfile must be/],
        ["MissingSettings", { properties: "<AnalyseStyleCopSettings>missing.json</AnalyseStyleCopSettings>" }, /AnalyseStyleCopSettings file not found/],
        ["DuplicateAnalyzer", { references: '<PackageReference Include="StyleCop.Analyzers" Version="1.1.118" />' }, /Remove the conflicting package reference/],
        ["OldTestPackage", { references: '<PackageReference Include="Analyse.4Tests" Version="1.1.0" />' }, /Remove the conflicting package reference/],
    ]) {
        const directory = project(name, options);
        restore(directory);
        const result = spawnSync("dotnet", ["build", directory, "--no-restore"],
            { cwd: temp, encoding: "utf8", env: consumerEnv });
        assert.notEqual(result.status, 0, name);
        assert.match((result.stdout || "") + (result.stderr || ""), expected);
    }
});

test("analyzer policy does not flow through a project reference", () => {
    const library = project("PrivateLibrary", { packageAttributes: `Version="${version}"` });
    build(library);
    const consumer = path.join(temp, "Downstream");
    fs.mkdirSync(consumer);
    fs.writeFileSync(path.join(consumer, "Downstream.csproj"), `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup>
  <ItemGroup><ProjectReference Include="../PrivateLibrary/PrivateLibrary.csproj" /></ItemGroup>
</Project>`);
    fs.writeFileSync(path.join(consumer, "Example.cs"), source.replaceAll("Example", "DownstreamExample"));
    const output = build(consumer);
    assert.doesNotMatch(output, /warning CS1591/);
    const resolved = run("msbuild", consumer, "-target:ResolvePackageAssets", "-getItem:Analyzer");
    assert.doesNotMatch(resolved, /StyleCop\.Analyzers\.dll|Roslynator\.CSharp\.Analyzers\.dll/);
});

test("generated code is not reported by Roslynator", () => {
    const directory = project("Generated");
    fs.renameSync(path.join(directory, "Example.cs"), path.join(directory, "Example.g.cs"));
    const output = build(directory);
    assert.doesNotMatch(output, /RCS1214|AD0001|CS8032/);
});

test("central package management and locked restore", () => {
    const directory = project("CentralPackages", {
        properties: "<RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>",
        packageAttributes: 'PrivateAssets="all"',
    });
    fs.writeFileSync(path.join(directory, "Directory.Packages.props"),
        `<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup>
  <ItemGroup><PackageVersion Include="Analyse" Version="${version}" /></ItemGroup></Project>`);
    assert.match(build(directory), /warning RCS1214/);
    run("restore", directory, "--configfile", path.join(temp, "NuGet.Config"),
        "--locked-mode", "-p:NuGetAudit=false");
});

test("multi-targeted projects use the same profile for each target", () => {
    const directory = project("MultiTarget", {
        properties: "<TargetFramework></TargetFramework><TargetFrameworks>net8.0;net10.0</TargetFrameworks>",
    });
    const output = build(directory);
    assert.match(output, /warning RCS1214.*\[.*TargetFramework=net8\.0\]/);
    assert.match(output, /warning RCS1214.*\[.*TargetFramework=net10\.0\]/);
});
