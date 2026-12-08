#!/usr/bin/env bash
set -eu
if command -v dotnet >/dev/null 2>&1; then
  dotnet_bin=$(command -v dotnet)
elif [ -x /home/box/.dotnet/dotnet ]; then
  dotnet_bin=/home/box/.dotnet/dotnet
else
  echo 'SKIP: dotnet SDK not available'
  exit 0
fi
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
temp_dir=$(mktemp -d)
trap 'rm -rf "$temp_dir"' EXIT
cat > "$temp_dir/ReferencePlanTests.csproj" <<'PROJECT'
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net8.0</TargetFramework>
    <LangVersion>5</LangVersion>
    <ImplicitUsings>disable</ImplicitUsings>
    <Nullable>disable</Nullable>
  </PropertyGroup>
</Project>
PROJECT
cp "$script_dir/../ReferencePlan.cs" "$script_dir/../SessionRules.cs" "$script_dir/ReferencePlanTests.cs" "$temp_dir/"
DOTNET_CLI_HOME="$temp_dir" DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1 DOTNET_NOLOGO=1 "$dotnet_bin" run --project "$temp_dir/ReferencePlanTests.csproj"
