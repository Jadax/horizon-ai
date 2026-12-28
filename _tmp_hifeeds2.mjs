import 'dotenv/config';
import { fetchRSSFeed } from './src/sources/rss.js';
const urls = [
  'https://navbharattimes.indiatimes.com/rssfeedstopstories.cms',
  'https://navbharattimes.indiatimes.com/rssfeeds/-2128816043.cms',
  'https://navbharattimes.indiatimes.com/rssfeeds/-2128936835.cms',
  'https://www.tv9hindi.com/feed/',
  'https://www.tv9hindi.com/rss/',
  'https://hindi.news18.com/rss/khabar/india.xml',
  'https://www.oneindia.com/rss/hindi-news-fb.xml',
  'https://hindi.oneindia.com/rss/news.xml',
  'https://www.patrika.com/rss/national-news/',
  'https://www.prabhatkhabar.com/rss/',
  'https://www.indiatv.in/rss/india.xml',
  'https://www.indiatv.in/rss/',
  'https://www.bollywoodlife.com/feed/',
  'https://www.filmibeat.com/rss/',
  'https://www.pinkvilla.com/feed',
  'https://www.hindustantimes.com/feeds/rss/entertainment/hindi-news/rssfeed.xml',
  'https://www.news18.com/rss/hindi/entertainment.xml',
  'https://www.livehindustan.com/rssfeed/79/22/latest-news.html',
  'https://www.jagran.com/rss/news-entertainment.xml',
];
const res = await Promise.allSettled(urls.map(async (u) => {
  const items = await fetchRSSFeed(u, 2);
  return `${items.length ? 'OK ' : '-- '}${u} | n=${items.length} lens=${items.map((i) => (i.selftext || '').length).join(',')} | ${(items[0]?.title || '').slice(0, 28)}`;
}));
for (let i = 0; i < urls.length; i++) {
  const r = res[i];
  console.log(r.status === 'fulfilled' ? r.value : `ERR ${urls[i]} | ${String(r.reason?.message).slice(0, 50)}`);
}
