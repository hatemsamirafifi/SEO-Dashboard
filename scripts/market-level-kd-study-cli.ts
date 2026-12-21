/**
 * Thin offline CLI entry point for the Market-Level KD study (18 subcommands).
 * Prints the JSON payload and sets the process exit code. Never calls live
 * HTTP/AI/D1 clients; live/locked gates fail closed inside the handlers.
 */
import process from "node:process";
import { runMarketLevelStudyCommand } from "./market-level-kd-study-commands";
import { prettyJson } from "./market-level-kd-study-shared";

const result = runMarketLevelStudyCommand(process.argv.slice(2));

process.stdout.write(prettyJson(result.payload));
process.exitCode = result.exitCode;
