import { realpathSync } from "node:fs"
import { turbopackRoot } from "./lib/turbopack-root.mjs"

/** @type {import('next').NextConfig} */
const nextConfig = {
  // A symlinked node_modules (e.g. a second checkout sharing one install) must sit inside Turbopack's root.
  // unzipper 0.12 (via exceljs, used by the client-side XLSX export) lazily
  // requires the optional '@aws-sdk/client-s3' for its S3 open helper, which
  // the app never calls. Resolve it to an empty module so bundling succeeds.
  turbopack: {
    root: turbopackRoot(process.cwd(), realpathSync("node_modules")),
    resolveAlias: { "@aws-sdk/client-s3": "./lib/empty-module.cjs" },
  },
  webpack(config) {
    config.resolve.alias = { ...config.resolve.alias, "@aws-sdk/client-s3": false }
    return config
  },
  // PGlite ships WASM + data files that must be loaded from node_modules at
  // runtime rather than bundled.
  serverExternalPackages: ["@electric-sql/pglite"],
  // Import only the icons/charts/animations a page uses, not each whole package.
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts", "motion"],
  },
  images: {
    unoptimized: true,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      // Lets Swagger UI on the local docs site (pnpm docs:dev) call the API.
      // Development only: production sends no CORS headers.
      ...(process.env.NODE_ENV === "production" ? [] : [{
        source: "/api/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "http://localhost:3001" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
          { key: "Access-Control-Allow-Headers", value: "Content-Type" },
        ],
      }]),
    ]
  },
}

export default nextConfig
