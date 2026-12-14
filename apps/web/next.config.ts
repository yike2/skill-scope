import type { NextConfig } from 'next';

// agentRules: false stops `next dev` from writing an AGENTS.md into apps/web.
// headers: no page may be framed (docs/dev/security.md A02); the only CSP directive so far.
const nextConfig: NextConfig = {
  agentRules: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};

export default nextConfig;
