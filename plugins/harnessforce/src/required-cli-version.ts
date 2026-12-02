// client-updates.md「pluginが必要とするCLIの版」: pluginが起動するCLIのcommandとoptionをすべて持つ最も古いCLIの版。
// pluginが新しいCLIのcommandかoptionを使い始める版で上げ、それ以外の理由では上げない。commands/setup.mdとcodex/skills/{setup,status,import}/SKILL.mdの版も同じ値にする。
export const REQUIRED_CLI_VERSION = "0.10.0";
