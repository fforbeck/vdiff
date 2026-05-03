import { Command } from "commander";
import { setConfigValue, getConfigValue, listConfig, getConfigPath } from "../config/store.js";

export const configCommand = new Command("config")
  .description("Manage vdiff configuration");

configCommand
  .command("set <key> <value>")
  .description("Set a configuration value")
  .option("-g, --global", "Use global config (~/.vdiff/config.json)")
  .action((key: string, value: string, options: { global?: boolean }) => {
    setConfigValue(key, value, options.global ?? false);
    const scope = options.global ? "(global)" : "(local)";
    console.log(`Set ${key} = ${maskSensitive(key, value)} ${scope}`);
  });

configCommand
  .command("get <key>")
  .description("Get a configuration value")
  .option("-g, --global", "Use global config only")
  .action((key: string, options: { global?: boolean }) => {
    const value = getConfigValue(key, options.global ?? false);
    if (value === undefined) {
      console.log(`${key} is not set`);
    } else {
      console.log(`${key} = ${maskSensitive(key, value)}`);
    }
  });

configCommand
  .command("list")
  .description("List all configuration values")
  .option("-g, --global", "Show global config only")
  .action((options: { global?: boolean }) => {
    const config = listConfig(options.global ?? false);
    const scope = options.global ? "(global)" : "(merged: global + local)";
    
    if (Object.keys(config).length === 0) {
      console.log("No configuration set.");
      console.log("\nGet started (use --global for global config):");
      console.log("  vdiff config set --global llm.provider anthropic");
      console.log("  vdiff config set --global llm.apiKey <your-api-key>");
      return;
    }
    
    console.log(`Configuration ${scope}:\n`);
    for (const [key, value] of Object.entries(config)) {
      console.log(`  ${key} = ${maskSensitive(key, String(value))}`);
    }
  });

configCommand
  .command("path")
  .description("Show config file paths")
  .action(() => {
    console.log(`Global: ${getConfigPath(true)}`);
    console.log(`Local:  ${getConfigPath(false)}`);
  });

function maskSensitive(key: string, value: string): string {
  const lower = key.toLowerCase();
  if (lower.includes("apikey") || lower.includes("api_key") || lower.includes("secret") || lower.includes("token")) {
    if (value.length <= 8) return "****";
    return value.slice(0, 4) + "..." + value.slice(-4);
  }
  return value;
}
