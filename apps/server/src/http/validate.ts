/**
 * 零依赖请求校验（P0 遗留③的轻量版）。
 *
 * 目的：路由里满屏 `String(body.x || '')` 既啰嗦又不一致——数字传成字符串会被静默接受，
 * 缺字段要到深处才炸。这里给出一个够用的小 schema：类型 + 必填 + 范围 + 枚举 + 长度，
 * 校验失败带**字段名**，直接 400 返回。
 */

export type FieldType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'any';

export interface FieldRule {
  type: FieldType;
  required?: boolean;
  /** 字符串/数组长度或数字最小值 */
  min?: number;
  /** 字符串/数组长度或数字最大值 */
  max?: number;
  enum?: readonly string[];
  /** 字符串先 trim 再校验与返回 */
  trim?: boolean;
  /** 取不到值时的默认值（不参与类型校验） */
  def?: unknown;
}

export type Schema = Record<string, FieldRule>;

export interface Validated {
  ok: true;
  value: Record<string, unknown>;
}

export interface Invalid {
  ok: false;
  error: string;
  field?: string;
}

function typeOk(t: FieldType, v: unknown): boolean {
  switch (t) {
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'boolean': return typeof v === 'boolean';
    case 'object': return typeof v === 'object' && v !== null && !Array.isArray(v);
    case 'array': return Array.isArray(v);
    default: return true;
  }
}

/**
 * 校验并返回**只含 schema 声明字段**的干净对象（多余字段丢弃，避免透传脏参数）。
 * @example validate({ dav: { type:'string', required:true, trim:true, min:1 } }, body)
 */
export function validate(schema: Schema, input: unknown): Validated | Invalid {
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const value: Record<string, unknown> = {};

  for (const [field, rule] of Object.entries(schema)) {
    let v = src[field];
    if (v === undefined || v === null || v === '') {
      if (rule.def !== undefined) { value[field] = rule.def; continue; }
      if (rule.required) return { ok: false, field, error: `${field} is required` };
      continue;
    }
    if (rule.type === 'string' && typeof v === 'string') {
      if (rule.trim !== false) v = v.trim();
      if (v === '' && rule.required) return { ok: false, field, error: `${field} is required` };
    }
    if (!typeOk(rule.type, v)) {
      return { ok: false, field, error: `${field} must be ${rule.type}` };
    }
    if (rule.enum && !rule.enum.includes(String(v))) {
      return { ok: false, field, error: `${field} must be one of ${rule.enum.join('/')}` };
    }
    const size = typeof v === 'string' || Array.isArray(v) ? v.length : typeof v === 'number' ? v : undefined;
    if (size !== undefined) {
      if (rule.min !== undefined && size < rule.min) return { ok: false, field, error: `${field} too small (min ${rule.min})` };
      if (rule.max !== undefined && size > rule.max) return { ok: false, field, error: `${field} too large (max ${rule.max})` };
    }
    value[field] = v;
  }
  return { ok: true, value };
}
