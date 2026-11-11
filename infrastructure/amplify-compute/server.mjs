// Entry point for the Amplify Hosting compute resource (must listen on port 3000).
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveRequest } from './handler.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const siteRoot = path.join(here, 'site')
const cache = new Map()

const site = {
	headers: JSON.parse(readFileSync(path.join(here, 'headers.json'), 'utf8')),
	read(relative) {
		if (cache.has(relative)) return cache.get(relative)
		const file = path.resolve(siteRoot, relative)
		if (!file.startsWith(siteRoot + path.sep)) return null
		try {
			const body = readFileSync(file)
			cache.set(relative, body)
			return body
		} catch {
			// Misses are not cached so random 404 probes cannot grow memory.
			return null
		}
	}
}

createServer((request, response) => {
	let result
	try {
		result = resolveRequest(
			{ method: request.method, url: request.url, accept: request.headers.accept },
			site
		)
	} catch (error) {
		console.error(error)
		result = {
			status: 500,
			headers: { ...site.headers, 'Content-Type': 'text/plain; charset=utf-8' },
			body: 'Internal Server Error\n'
		}
	}
	const body = typeof result.body === 'string' ? Buffer.from(result.body) : result.body
	response.writeHead(result.status, { ...result.headers, 'Content-Length': body.length })
	response.end(request.method === 'HEAD' ? undefined : body)
}).listen(Number(process.env.PORT) || 3000)
