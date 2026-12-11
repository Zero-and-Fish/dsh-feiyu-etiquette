/**
 * 测试用本地 mock 服务：模拟 OpenAI 兼容的 /v1/chat/completions。
 * 零依赖，只用 node:http。
 */

import http from 'node:http'

/**
 * @param {(req: http.IncomingMessage, res: http.ServerResponse, body: any) => void} handler
 * @returns {Promise<{ server, port, baseUrl, close: () => Promise<void>, requests: any[] }>}
 */
export async function startMockServer(handler) {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      let body
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        body = null
      }
      requests.push({ method: req.method, url: req.url, headers: req.headers, body })
      handler(req, res, body)
    })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

/** 回一个「正常改写成功」的 OpenAI 风格响应。 */
export function replyContent(res, content, status = 200) {
  const payload = JSON.stringify({
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  })
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(payload)
}

/** 回一个错误响应。 */
export function replyError(res, status, text = 'mock error') {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { message: text } }))
}
