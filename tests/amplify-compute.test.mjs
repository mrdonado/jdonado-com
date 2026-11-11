import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import {
	MARKDOWN_404,
	prefersMarkdown,
	resolveRequest
} from '../infrastructure/amplify-compute/handler.mjs'
import { buildAmplifyHosting, parseGlobalHeaders } from '../scripts/build-amplify-hosting.mjs'

const files = {
	'index.html': '<h1>Javier Donado</h1>',
	'index.md': '# Javier Donado\n',
	'404.html': '<h1>Not found</h1>',
	'about/index.html': '<h1>About</h1>'
}
const site = {
	headers: { 'Strict-Transport-Security': 'max-age=31536000' },
	read: (file) => files[file] ?? null
}
const get = (url, accept) => resolveRequest({ method: 'GET', url, accept }, site)

test('Markdown is selected only when explicitly preferred', () => {
	for (const [accept, expected] of [
		['text/markdown', true],
		['text/markdown, text/html;q=0.9', true],
		['text/markdown;q=0.8, text/html;q=0.5', true],
		['text/markdown;q=0', false],
		['text/html, text/markdown', false],
		['text/html,application/xhtml+xml,*/*;q=0.8', false],
		['*/*', false],
		['', false],
		[undefined, false]
	]) {
		assert.equal(prefersMarkdown(accept), expected, String(accept))
	}
})

test('homepage negotiates Markdown and HTML with Vary: Accept', () => {
	const markdown = get('/', 'text/markdown')
	assert.equal(markdown.status, 200)
	assert.equal(markdown.headers['Content-Type'], 'text/markdown; charset=utf-8')
	assert.equal(markdown.headers.Vary, 'Accept')
	assert.equal(markdown.headers['Strict-Transport-Security'], 'max-age=31536000')
	assert.match(markdown.headers['Cache-Control'], /private/)
	assert.equal(markdown.body, files['index.md'])

	const html = get('/?utm=x', 'text/html')
	assert.equal(html.status, 200)
	assert.equal(html.headers['Content-Type'], 'text/html; charset=utf-8')
	assert.equal(html.headers.Vary, 'Accept')
	assert.equal(html.body, files['index.html'])
})

test('missing pages keep 404 and return Markdown only when requested', () => {
	const markdown = get('/__ora-404-probe', 'text/markdown')
	assert.equal(markdown.status, 404)
	assert.equal(markdown.headers['Content-Type'], 'text/markdown; charset=utf-8')
	assert.equal(markdown.headers.Vary, 'Accept')
	assert.equal(markdown.headers['Cache-Control'], 'no-store')
	assert.equal(markdown.body, MARKDOWN_404)
	assert.ok(MARKDOWN_404.length >= 20)
	assert.match(MARKDOWN_404, /\(https:\/\/www\.jdonado\.com\/llms\.txt\)/)
	assert.match(MARKDOWN_404, /\(https:\/\/www\.jdonado\.com\/sitemap-index\.xml\)/)

	const html = get('/__ora-404-probe/', 'text/html')
	assert.equal(html.status, 404)
	assert.equal(html.headers['Content-Type'], 'text/html; charset=utf-8')
	assert.equal(html.body, files['404.html'])
})

test('static fallback serves directory indexes and refuses traversal', () => {
	const redirect = get('/about?x=1', 'text/html')
	assert.equal(redirect.status, 301)
	assert.equal(redirect.headers.Location, '/about/?x=1')
	const page = get('/about/', 'text/markdown')
	assert.equal(page.status, 200)
	assert.equal(page.body, files['about/index.html'])
	for (const url of [
		'/about/..%2findex.html',
		'/%2e%2e%2fsecret.html',
		'/about/%00',
		'/%E0%A4%A'
	]) {
		assert.equal(get(url, 'text/html').status, 404, url)
	}
	const post = resolveRequest({ method: 'POST', url: '/' }, site)
	assert.equal(post.status, 405)
	assert.equal(post.headers.Allow, 'GET, HEAD')
})

test('compute reuses the global security headers from customHttp.yml', () => {
	const headers = parseGlobalHeaders(
		readFileSync(new URL('../customHttp.yml', import.meta.url), 'utf8')
	)
	assert.equal(headers['Strict-Transport-Security'], 'max-age=31536000; includeSubDomains')
	assert.equal(headers['X-Content-Type-Options'], 'nosniff')
	assert.equal(headers['X-Frame-Options'], 'SAMEORIGIN')
	assert.match(headers['Content-Security-Policy'], /^default-src 'self'; script-src 'self' /)
	assert.match(headers['Content-Security-Policy'], / manifest-src 'self';$/)
	assert.doesNotMatch(headers['Content-Security-Policy'], /\s{2}|\n/)
	assert.equal(headers['Cache-Control'], undefined)
})

const freePort = async () => {
	const server = createServer().listen(0)
	await once(server, 'listening')
	const { port } = server.address()
	server.close()
	return port
}

test('built bundle has a valid manifest and a working compute server', async () => {
	const work = mkdtempSync(path.join(tmpdir(), 'amplify-hosting-'))
	const dist = path.join(work, 'dist')
	for (const [file, body] of Object.entries({ ...files, 'llms.txt': 'llms' })) {
		mkdirSync(path.dirname(path.join(dist, file)), { recursive: true })
		writeFileSync(path.join(dist, file), body)
	}
	const out = path.join(work, '.amplify-hosting')
	let child
	try {
		const manifest = buildAmplifyHosting({ dist, out })
		assert.deepEqual(
			JSON.parse(readFileSync(path.join(out, 'deploy-manifest.json'), 'utf8')),
			manifest
		)
		assert.equal(manifest.version, 1)
		assert.equal(manifest.routes.at(-1).path, '/*')
		assert.deepEqual(manifest.routes[0], { path: '/', target: { kind: 'Compute', src: 'default' } })
		assert.match(manifest.framework.version, /^\d+\.\d+\.\d+/)
		assert.equal(readFileSync(path.join(out, 'static', 'llms.txt'), 'utf8'), 'llms')
		const compute = path.join(out, 'compute', 'default')
		assert.equal(readFileSync(path.join(compute, 'site', 'index.md'), 'utf8'), files['index.md'])

		const port = await freePort()
		child = spawn(process.execPath, [manifest.computeResources[0].entrypoint], {
			cwd: compute,
			env: { ...process.env, PORT: String(port) },
			stdio: 'inherit'
		})
		const base = `http://127.0.0.1:${port}`
		let markdown
		for (let attempt = 0; !markdown; attempt++) {
			try {
				markdown = await fetch(`${base}/`, { headers: { Accept: 'text/markdown' } })
			} catch (error) {
				if (attempt > 50) throw error
				await new Promise((resolve) => setTimeout(resolve, 50))
			}
		}
		assert.equal(markdown.status, 200)
		assert.equal(markdown.headers.get('content-type'), 'text/markdown; charset=utf-8')
		assert.equal(markdown.headers.get('vary'), 'Accept')
		assert.equal(
			markdown.headers.get('strict-transport-security'),
			'max-age=31536000; includeSubDomains'
		)
		assert.equal(await markdown.text(), files['index.md'])

		const html = await fetch(`${base}/`, { headers: { Accept: 'text/html' } })
		assert.equal(html.headers.get('content-type'), 'text/html; charset=utf-8')
		assert.equal(await html.text(), files['index.html'])

		const missing = await fetch(`${base}/missing`, { headers: { Accept: 'text/markdown' } })
		assert.equal(missing.status, 404)
		assert.equal(missing.headers.get('content-type'), 'text/markdown; charset=utf-8')
		assert.equal(await missing.text(), MARKDOWN_404)

		const head = await fetch(`${base}/`, { method: 'HEAD', headers: { Accept: 'text/markdown' } })
		assert.equal(head.status, 200)
		assert.equal(head.headers.get('content-length'), String(files['index.md'].length))
	} finally {
		child?.kill()
		rmSync(work, { recursive: true, force: true })
	}
})
