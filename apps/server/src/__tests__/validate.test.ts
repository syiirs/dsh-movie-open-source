import { describe, expect, it } from 'vitest';

/**
 * 请求校验（零依赖小 schema）。
 * 重点不是「功能多」，而是：缺字段/类型错/超长要在路由入口 400 掉，别带着脏参数跑到底。
 */
import { validate } from '../http/validate.ts';

describe('validate 请求校验', () => {
  const schema = {
    dav: { type: 'string' as const, required: true, trim: true, min: 1, max: 20 },
    url: { type: 'string' as const, trim: true, max: 40 },
    allowDowngrade: { type: 'boolean' as const },
  };

  it('正常通过并 trim 字符串', () => {
    const r = validate(schema, { dav: '  video/A  ', allowDowngrade: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual({ dav: 'video/A', allowDowngrade: true });
  });

  it('缺必填字段报字段名', () => {
    const r = validate(schema, {});
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.field).toBe('dav');
    expect(r.error).toContain('required');
  });

  it('空白字符串视为缺失', () => {
    const r = validate(schema, { dav: '   ' });
    expect(r.ok).toBe(false);
  });

  it('类型错误指明期望类型', () => {
    const r = validate(schema, { dav: 123 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('must be string');
  });

  it('超长按字符数拦截', () => {
    const r = validate(schema, { dav: 'x'.repeat(21) });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('too large');
  });

  it('丢弃未声明字段（不透传脏参数）', () => {
    const r = validate(schema, { dav: 'a', evil: 'rm -rf /' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).not.toHaveProperty('evil');
  });

  it('enum 与默认值生效', () => {
    const r1 = validate({ mode: { type: 'string', enum: ['list', 'detail'] } }, { mode: 'other' });
    expect(r1.ok).toBe(false);
    const r2 = validate({ limit: { type: 'number', def: 20 } }, {});
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.value.limit).toBe(20);
  });
});
