import path from "node:path";

import { mkdir, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

export const require = createRequire(import.meta.url);
export const root = fileURLToPath(new URL("../../", import.meta.url));
const testCache = path.join(root, ".next", "cache");
await mkdir(testCache,{recursive:true});
const tmp = await mkdtemp(path.join(testCache, "portal-reading-test-"));
const webpackLib = require("next/dist/compiled/webpack/webpack");

const loader = path.join(tmp, "tsx.cjs");
await writeFile(loader, `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=function(src){return ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText}`);
await writeFile(path.join(tmp, "index.mjs"), `
  import React from "react";
  import {createRoot} from "react-dom/client";
  import {NextIntlClientProvider} from "next-intl";
  import messages from "@/messages/ko.json";
  import Workspace from "@/app/components/admin/ReviewWorkspace";
  createRoot(document.getElementById("root")).render(
    React.createElement(NextIntlClientProvider, {locale:"ko",timeZone:"Asia/Seoul",messages}, React.createElement(Workspace))
  );
`);
await new Promise((resolve, reject) => webpackLib.webpack({
  mode: "development", entry: path.join(tmp, "index.mjs"), devtool: false,
  plugins:[new webpackLib.webpack.DefinePlugin({"process.env":JSON.stringify({NODE_ENV:"development"})})],
  output: { path: tmp, filename: "bundle.js" },
  resolve: { alias: { "@": root }, extensions: [".tsx", ".ts", ".js", ".mjs", ".json"], modules: [path.join(root, "node_modules"), "node_modules"] },
  module: { rules: [{ test: /\.tsx?$/, use: loader }, { test: /\.css$/, type: "asset/source" }] },
}, (error, stats) => error || stats.hasErrors() ? reject(error || Error(stats.toString({ all:false, errors:true }))) : resolve()));
export const bundle = await readFile(path.join(tmp, "bundle.js"));
registerHooks({ resolve(s, c, next) {
  try { return next(s, c); } catch (e) { if (s.startsWith(".") && !path.extname(s)) return next(s+".ts",c); throw e; }
} });
