import base from "../playwright.config";
import { defineConfig } from "@playwright/test";

// Local only (not committed): reuse this worktree's running fixture dev server on 4191.
export default defineConfig({
  ...base,
  use: { ...base.use, baseURL: "http://127.0.0.1:4191", channel: undefined,
    launchOptions: { chromiumSandbox: false, executablePath: "/usr/bin/google-chrome", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] } },
  webServer: undefined, globalSetup: undefined, testDir: ".",
});
