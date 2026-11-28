import type { APIRoute, GetStaticPaths } from 'astro';
import { getPosts, formatDate, type Post } from '../../lib/posts';
import { renderOgImage } from '../../og/render';

export const getStaticPaths: GetStaticPaths = async () => {
  const posts = await getPosts();
  return posts.map((post) => ({ params: { slug: post.id }, props: { post } }));
};

export const GET: APIRoute = async ({ props }) => {
  const { post } = props as { post: Post };
  const tags = post.data.tags.map((t) => `#${t}`).join('  ');
  const png = await renderOgImage({
    title: post.data.title,
    footer: [formatDate(post.data.pubDate), tags].filter(Boolean).join('   '),
  });
  return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } });
};
