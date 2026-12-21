import { expect } from "chai";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

const root = join(__dirname, "..");

describe("package manager setup", () => {
  it("has no pnpm-workspace.yaml at the repo root", () => {
    expect(existsSync(join(root, "pnpm-workspace.yaml"))).to.equal(false);
  });

  it("pins pnpm 10 in package.json", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.packageManager).to.equal("pnpm@10.34.10");
  });
});
