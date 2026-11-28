import { describe, expect, it } from 'vitest';
import { catalogScoreKey } from '../catalog-rating';
import { projectCatalog } from '../public-catalog';

describe('public catalog projection', () => {
  it('includes only display metadata and ratings with a verified source', () => {
    const movie = {
      id: 'fixture1', title: '示例影片', year: 2025, kind: '电影', score: 7.5,
      cover: 'https://image.tmdb.org/t/p/w500/fixture.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/fixture.jpg?token=private',
      intro: '查看 https://example.com/private',
      dav: 'baidu/video/secret', shareLink: 'https://example.com/share', cookie: 'fixture-secret',
    };
    const result = projectCatalog([movie], { fixture1: [catalogScoreKey(movie), 'TMDB'] });
    expect(result.items[0]).toMatchObject({ title: '示例影片', cover: movie.cover, backdrop: '', intro: '' });
    expect(result.items[0]).not.toHaveProperty('dav');
    expect(result.items[0]).not.toHaveProperty('shareLink');
    expect(result.items[0]).not.toHaveProperty('cookie');
    expect(result.ratings.fixture1).toEqual([catalogScoreKey(movie), 'TMDB']);
    expect(projectCatalog([movie], { fixture1: ['different title', 'TMDB'] }).ratings.fixture1).toBeUndefined();
  });

  it('rejects empty and duplicate entries before replacing a catalog', () => {
    expect(() => projectCatalog([], {})).toThrow();
    const movie = { id: 'fixture', title: '示例' };
    expect(() => projectCatalog([movie, movie], {})).toThrow();
  });

  it('uses an approved backdrop for a cover available only in the publisher’s local cache', () => {
    const backdrop = 'https://image.tmdb.org/t/p/w500/backdrop.jpg';
    const movie = { id: 'fixture', title: '示例', cover: 'covers_all/db_123.jpg', backdrop };
    expect(projectCatalog([movie], {}).items[0]).toMatchObject({ cover: backdrop, backdrop });
  });
});
