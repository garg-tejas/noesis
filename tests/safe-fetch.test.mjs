import assert from "node:assert/strict"
import test from "node:test"
import "./support/resolve.mjs"

const { assertSafeUrl, createGuardedLookup, isPublicAddress, safeFetch, UnsafeUrlError } = await import("../lib/safe-fetch.ts")
const { fetchSubstackPost, htmlToText, parseSubstackUrl } = await import("../lib/substack-post.ts")

test("private, loopback, link-local, metadata and embedded addresses are not public", () => {
  for (const address of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "::ffff:127.0.0.1", "::ffff:a9fe:a9fe",
    "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "2001:db8::1", "ff02::1", "not-an-ip", "",
  ]) assert.equal(isPublicAddress(address), false, address)
  for (const address of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "104.18.1.1", "2606:4700:4700::1111"]) {
    assert.equal(isPublicAddress(address), true, address)
  }
})

test("only plain https URLs to named or public hosts are accepted", () => {
  for (const url of [
    "http://example.com", "file:///etc/passwd", "ftp://example.com", "https://user:pw@example.com", "https://example.com:8443",
    "https://127.0.0.1", "https://2130706433", "https://0x7f.1", "https://[::1]", "https://[::ffff:127.0.0.1]", "https://localhost", "nonsense",
  ]) assert.throws(() => assertSafeUrl(url), UnsafeUrlError, url)
  assert.equal(assertSafeUrl("https://example.com/p/x").hostname, "example.com")
})

const lookupWith = (addresses, options) => new Promise((resolve, reject) => {
  createGuardedLookup((_host, _options, callback) => callback(null, addresses))("host.example", options, (error, address, family) =>
    error ? reject(error) : resolve({ address, family }))
})

test("a name that resolves to any private address is refused when the socket connects", async () => {
  const good = { address: "1.1.1.1", family: 4 }
  await assert.rejects(lookupWith([{ address: "169.254.169.254", family: 4 }], { all: true }), UnsafeUrlError)
  await assert.rejects(lookupWith([good, { address: "::1", family: 6 }], { all: false }), UnsafeUrlError)
  await assert.rejects(lookupWith([], { all: true }), UnsafeUrlError)
  assert.deepEqual(await lookupWith([good], { all: true }), { address: [good], family: undefined })
  assert.deepEqual(await lookupWith([good], {}), good)
})

test("every redirect hop is checked and loops end", async () => {
  const redirect = (location) => async () => ({ status: 302, location, body: "" })
  await assert.rejects(safeFetch("https://example.com", { transport: redirect("https://169.254.169.254/latest/meta-data") }), UnsafeUrlError)
  await assert.rejects(safeFetch("https://example.com", { transport: redirect("http://example.com") }), UnsafeUrlError)
  let calls = 0
  await assert.rejects(safeFetch("https://example.com", {
    transport: async () => { calls++; return { status: 302, location: "/again", body: "" } },
  }), /Too many redirects/)
  assert.equal(calls, 4)
})

test("Substack URLs: posts, publications, share links and lookalikes", () => {
  assert.deepEqual(parseSubstackUrl("https://a.substack.com/p/my-post?utm=1"), { origin: "https://a.substack.com", slug: "my-post" })
  assert.deepEqual(parseSubstackUrl("http://letters.example.com/p/post/"), { origin: "https://letters.example.com", slug: "post" })
  assert.deepEqual(parseSubstackUrl("https://open.substack.com/pub/a/p/my-post?r=x"), { origin: "https://a.substack.com", slug: "my-post" })
  assert.deepEqual(parseSubstackUrl("https://a.substack.com/"), { origin: "https://a.substack.com", slug: null })
  assert.equal(parseSubstackUrl("https://a.substack.com/p/..%2f..%2fadmin").slug, null)
  assert.throws(() => parseSubstackUrl("javascript:alert(1)"), /valid Substack URL/)
})

test("HTML becomes text with entities decoded exactly once", () => {
  assert.equal(htmlToText("<p>It&#8217;s &amp;lt;b&amp;gt; &#x201C;ok&#x201D;</p><script>steal()</script><p>Next&nbsp;line &bogus;</p>"),
    "It’s &lt;b&gt; “ok”\n\nNext line &bogus;")
})

test("a post is normalised, and hostile fields from the feed are dropped", async () => {
  const post = await fetchSubstackPost("https://a.substack.com/p/x", {
    transport: async (url) => {
      assert.equal(url.href, "https://a.substack.com/api/v1/posts/x")
      return { status: 200, location: null, body: JSON.stringify({ title: "T", body_html: "<p>Body</p>", canonical_url: "javascript:alert(1)", publishedBylines: [{ name: "Ann" }] }) }
    },
  })
  assert.deepEqual([post.text, post.author, post.canonicalUrl], ["Body", "Ann", "https://a.substack.com/p/x"])
})
