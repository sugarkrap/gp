#!/usr/bin/env node
/**
 * download-fbx2gltf.js
 *
 * Downloads the FBX2gltf binary for your platform and places it in tools/bin/
 * 
 * Usage:
 *   node tools/download-fbx2gltf.js
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import https from "https";
import { createWriteStream } from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BIN_DIR = path.join(__dirname, "bin");

// Map of platform to asset name patterns
const PLATFORM_MAP = {
  win32: {
    pattern: "win64.exe",
    execName: "FBX2glTF.exe",
  },
  darwin: {
    pattern: "macos.zip",
    execName: "FBX2glTF",
  },
  linux: {
    pattern: "linux.zip",
    execName: "FBX2glTF",
  },
};

async function fetchLatestRelease() {
  return new Promise((resolve, reject) => {
    https.get(
      "https://api.github.com/repos/facebookincubator/FBX2glTF/releases/latest",
      {
        headers: { "User-Agent": "FBX2glTF-downloader" },
      },
      (response) => {
        let data = "";
        response.on("data", (chunk) => {
          data += chunk;
        });
        response.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.message) {
              reject(new Error(json.message));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(e);
          }
        });
      },
    ).on("error", reject);
  });
}

async function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    const file = createWriteStream(destPath);
    https
      .get(url, { headers: { "User-Agent": "FBX2glTF-downloader" } }, (response) => {
        // Handle redirects
        if (response.statusCode === 302 || response.statusCode === 301) {
          file.destroy();
          downloadFile(response.headers.location, destPath)
            .then(resolve)
            .catch(reject);
          return;
        }

        if (response.statusCode !== 200) {
          file.destroy();
          reject(new Error(`HTTP ${response.statusCode}: ${url}`));
          return;
        }

        response.pipe(file);
      })
      .on("error", (err) => {
        file.destroy();
        reject(err);
      });

    file.on("finish", () => {
      file.close();
      resolve();
    });

    file.on("error", (err) => {
      fs.unlink(destPath, () => {}); // Delete the incomplete file
      reject(err);
    });
  });
}

async function main() {
  const platform = process.platform;
  const config = PLATFORM_MAP[platform];

  if (!config) {
    console.error(
      `❌ Unsupported platform: ${platform}`,
    );
    console.error(
      "   Visit https://github.com/facebookincubator/FBX2glTF/releases to download manually",
    );
    process.exit(1);
  }

  // Ensure bin directory exists
  if (!fs.existsSync(BIN_DIR)) {
    fs.mkdirSync(BIN_DIR, { recursive: true });
  }

  try {
    console.log(`📥 Fetching latest FBX2gltf release...`);
    const release = await fetchLatestRelease();
    const tagName = release.tag_name;
    console.log(`   Version: ${tagName}`);

    // Find the asset for this platform
    const asset = release.assets.find((a) =>
      a.name.includes(config.pattern)
    );

    if (!asset) {
      throw new Error(
        `No ${config.pattern} asset found in release ${tagName}`,
      );
    }

    const downloadUrl = asset.browser_download_url;
    const destPath = path.join(BIN_DIR, asset.name);

    console.log(`📥 Downloading from GitHub...`);
    await downloadFile(downloadUrl, destPath);
    console.log(`✓ Downloaded: ${asset.name}`);

    // For Windows, we're done
    if (platform === "win32") {
      console.log(
        `✓ FBX2gltf is ready! Run 'pnpm convert-models' to convert your models.`,
      );
      return;
    }

    // For macOS and Linux, extract zip
    console.log(`📦 Extracting...`);

    const { execSync } = await import("child_process");
    try {
      execSync(`unzip -o "${destPath}" -d "${BIN_DIR}"`, { stdio: "inherit" });
    } catch (e) {
      console.error(
        `❌ Failed to extract. Please manually extract: unzip -o "${destPath}" -d "${BIN_DIR}"`,
      );
      process.exit(1);
    }

    // Make executable
    const execPath = path.join(BIN_DIR, config.execName);
    if (fs.existsSync(execPath)) {
      fs.chmodSync(execPath, 0o755);
      console.log(`✓ Made executable: ${execPath}`);

      // Clean up zip
      fs.unlinkSync(destPath);
      console.log(`✓ Cleaned up downloaded archive`);

      console.log(
        `✓ FBX2gltf is ready! Run 'pnpm convert-models' to convert your models.`,
      );
    }
  } catch (err) {
    console.error(`❌ Download failed: ${err.message}`);
    console.error(
      `\n   Download manually from: https://github.com/facebookincubator/FBX2glTF/releases`,
    );
    console.error(`   Then extract to: ${BIN_DIR}/`);
    process.exit(1);
  }
}

main();
