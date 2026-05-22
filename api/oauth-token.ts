/**
 * 腾讯云云函数 SCF: OAuth Token Exchange Proxy
 *
 * 隐藏 client_secret，前端只发送 authorization code 和 redirect_uri，
 * 服务端注入 client_id + client_secret 完成 token 交换。
 *
 * 环境变量（在 SCF 控制台配置）：
 *   - INTERVALS_ICU_CLIENT_ID
 *   - INTERVALS_ICU_CLIENT_SECRET
 *
 * API 网关触发器，路径建议：POST /oauth/token
 */

const TOKEN_URL = 'https://intervals.icu/api/oauth/token';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

interface APIGatewayEvent {
  httpMethod: string;
  headers: Record<string, string>;
  body: string | null;
  path: string;
}

interface APIGatewayResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export async function main_handler(event: APIGatewayEvent): Promise<APIGatewayResult> {
  // Handle CORS preflight
  if (event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 204,
      headers: CORS_HEADERS,
      body: '',
    };
  }

  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Method not allowed' }),
    };
  }

  // Parse request body — API 网关可能传 JSON string 或已解析对象
  let parsed: any;
  try {
    parsed = typeof event.body === 'string' ? JSON.parse(event.body) : event.body;
  } catch {
    return {
      statusCode: 400,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Invalid JSON body' }),
    };
  }

  const { code } = parsed || {};

  if (!code) {
    return {
      statusCode: 400,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Missing required field: code' }),
    };
  }

  const clientId = process.env.INTERVALS_ICU_CLIENT_ID;
  const clientSecret = process.env.INTERVALS_ICU_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    console.error('Missing env: INTERVALS_ICU_CLIENT_ID / INTERVALS_ICU_CLIENT_SECRET');
    return {
      statusCode: 500,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Server OAuth configuration incomplete' }),
    };
  }

  try {
    // Intervals.icu OAuth token exchange only requires client_id, client_secret, and code.
    // Do NOT send redirect_uri or grant_type — they are not in the official spec.
    // See: https://forum.intervals.icu/t/intervals-icu-oauth-support/2759
    const formData = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code: code as string,
    });

    const tokenResp = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData.toString(),
    });

    const respBody = await tokenResp.text();

    if (!tokenResp.ok) {
      console.error(`Token exchange failed (${tokenResp.status}): ${respBody}`);
      return {
        statusCode: tokenResp.status,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: `Token exchange failed: ${respBody}` }),
      };
    }

    return {
      statusCode: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      body: respBody,
    };
  } catch (err: any) {
    console.error('Token exchange error:', err);
    return {
      statusCode: 500,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: err.message || 'Internal server error' }),
    };
  }
}
