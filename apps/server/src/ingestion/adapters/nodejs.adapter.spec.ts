import { nodeNotices, parseNodePost, parseNodeRss } from './nodejs.adapter.js';

const item = (title: string, link: string, date = 'Wed, 02 Dec 2026 12:00:00 GMT') =>
  `<item><title><![CDATA[${title}]]></title><link>${link}</link><guid isPermaLink="false">/x?1</guid><pubDate>${date}</pubDate></item>`;

// nodejs.org 글의 모양을 줄인 것 (예고 → 릴리스 날 같은 주소에서 결과 글로 바뀜)
const announced = `<html><body><script>var x = "Node.js v1.2.3"</script><main><h1>Wednesday, December 9, 2026 Security Releases</h1>
<p>The Node.js project will release new versions of the 26.x, 24.x, and 22.x release lines on or shortly after Wednesday, December 9th, 2026.</p>
<p>The highest severity issue fixed in these releases is HIGH.</p>
<h2>Impact</h2>
<p>The highest severity issue fixed in the 26.x release line is <strong>HIGH</strong>.</p>
<p>The highest severity issue fixed in the 24.x release line is MEDIUM.</p>
<p>The highest severity issue fixed in the 22.x release line is LOW.</p></main>
<aside>v26.14.0 Latest LTS</aside></body></html>`;

const released = `<main><h1>Wednesday, November 11, 2026 Security Releases</h1>
<h2>Security releases available</h2><p>Updates are now available for the 26.x, 24.x, 22.x Node.js release lines for the following issues.</p>
<h3>HTTP/2: remote abort (CVE-2026-123863) - (high)</h3><p>Impact: This vulnerability affects all users in active release lines: 24.x, 26.x</p>
<h2>Downloads and release details</h2><ul><li><a>Node.js v22.23.5</a></li><li><a>Node.js v24.22.3</a></li><li><a>Node.js v26.13.1</a></li></ul>
<h2>Summary</h2><p>The highest severity issue fixed in the 26.x release line is HIGH.</p><p>The highest severity issue fixed in the 24.x release line is HIGH.</p><p>The highest severity issue fixed in the 22.x release line is HIGH.</p>
<p>See also Node.js v99.0.0 in the release schedule.</p></main>`;

describe('Node.js 보안 공지 RSS', () => {
  it('보안 릴리스 글만, 제목의 릴리스 날짜와 함께 읽는다', () => {
    const xml = `<rss><channel>${[
      item('Wednesday, December 9, 2026 Security Releases', 'https://nodejs.org/en/blog/vulnerability/december-2026-security-releases'),
      item('Developing a minimally HashDoS resistant integer hash for V8', 'https://nodejs.org/en/blog/vulnerability/march-2026-hashdos'),
      item('Tuesday, March 24, 2026 Security Releases', 'https://evil.example/en/blog/vulnerability/march-2026-security-releases'),
      item('Tuesday, March 24, 2026 Security Releases', 'https://nodejs.org/en/blog/release/v24.0.0'),
      item('Tuesday, March 24, 2026 Security Releases', 'https://nodejs.org/en/blog/vulnerability/march-2026-security-releases', 'someday'),
    ].join('')}</channel></rss>`;
    expect(parseNodeRss(xml)).toEqual([
      {
        slug: 'december-2026-security-releases',
        url: 'https://nodejs.org/en/blog/vulnerability/december-2026-security-releases',
        releaseDate: new Date('2026-12-09T00:00:00Z'),
        publishedAt: new Date('2026-12-02T12:00:00Z'),
      },
    ]);
  });
});

describe('Node.js 보안 공지 본문', () => {
  const post = { slug: 'december-2026-security-releases', url: 'https://nodejs.org/en/blog/vulnerability/december-2026-security-releases', releaseDate: new Date('2026-12-09T00:00:00Z'), publishedAt: new Date('2026-12-02T12:00:00Z') };

  it('예고 글: 라인별 심각도를 읽고, 가장 높은 심각도로 예고 한 건을 만든다', () => {
    const content = parseNodePost(announced);
    expect(content.released).toBe(false);
    expect(Object.fromEntries(content.lines)).toEqual({ '26': 'HIGH', '24': 'MEDIUM', '22': 'LOW' });
    expect(content.fixed.size).toBe(0);
    expect(nodeNotices(post, content)).toEqual([
      { externalId: 'december-2026-security-releases', title: 'Node.js 12월 9일 보안 릴리스 예고', url: post.url, publishedAt: post.publishedAt, severity: 'HIGH', releaseLine: null },
    ]);
  });

  it('결과 글: 라인마다 고친 버전과 함께 한 건씩 만든다', () => {
    const content = parseNodePost(released);
    expect(content.released).toBe(true);
    expect(Object.fromEntries(content.fixed)).toEqual({ '22': '22.23.5', '24': '24.22.3', '26': '26.13.1' });
    const notices = nodeNotices({ ...post, slug: 'november-2026-security-releases', releaseDate: new Date('2026-11-11T00:00:00Z') }, content);
    expect(notices.map((n) => [n.externalId, n.title, n.severity, n.releaseLine])).toEqual([
      ['november-2026-security-releases:26', 'Node.js 26 보안 업데이트(26.13.1)', 'HIGH', '26'],
      ['november-2026-security-releases:24', 'Node.js 24 보안 업데이트(24.22.3)', 'HIGH', '24'],
      ['november-2026-security-releases:22', 'Node.js 22 보안 업데이트(22.23.5)', 'HIGH', '22'],
    ]);
    expect(notices[0].publishedAt).toEqual(new Date('2026-11-11T00:00:00Z'));
  });

  it('형식이 바뀌어 라인을 못 읽으면 비어 있다 (어댑터가 실패로 남긴다)', () => {
    expect(parseNodePost('<main>Security releases available</main>').lines.size).toBe(0);
  });
});
