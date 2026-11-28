import { describe, expect, it } from 'vitest';
import { parseName, stripName } from '../lib/canonical.ts';

/**
 * 命名规则的验收基座：20 条真实样本。
 * 任何改动都必须让这 20 条全绿；新增样本只能追加。
 */
const CASES: Array<[string, string]> = [
  ['X 肖申克的救赎（1994）英三语 硬', '肖申克的救赎'],
  ['Q请回答1988(2015) 20集全', '请回答1988'],
  ['J 机智医生生活 1-2季 内封中字', '机智医生生活'],
  ['H 黑袍纠察队（2019）1-4季 全集', '黑袍纠察队'],
  ['F疯K 动W 城2', '疯K 动W 城2'], // 前缀码剥掉后仍是脏名，靠字典/人工清单接手
  ['凡人修仙传 4K HDR 60帧 简中', '凡人修仙传'],
  ['The.Last.of.Us.S01.2160p.WEB-DL.HDR', 'The Last of Us'],
  ['与神同行：罪与罚 全2部 REMUX 杜比视界', '与神同行：罪与罚'],
  ['疾速追杀1', '疾速追杀'],
  ['速度与激情10 1080p 内封简英', '速度与激情10'],
  ['《猎杀T34 》蓝光原盘REMUX', '猎杀T34'],
  ['阿凡达3：火与烬（2025）4K 高码', '阿凡达3：火与烬'],
  ['神探狄仁杰 第1部 国语中字', '神探狄仁杰'],
  ['请回答1988 全20集 1080p', '请回答1988'],
  ['怪奇物语 Season 4 杜比视界', '怪奇物语'],
  ['沙丘2（2024）IMAX 2160p DV', '沙丘2'],
  ['繁花(2023)全30集 4K 精修', '繁花'],
  ['XX 这只是测试', '这只是测试'],
  ['繁花（2023）', '繁花'],
  ['', ''],
];

describe('canonical.parseName', () => {
  it('20 条真实样本全部按规则清洗', () => {
    for (const [input, want] of CASES) {
      expect(stripName(input), `输入：${input}`).toBe(want);
    }
  });

  it('年份被抽出且不留在名字里', () => {
    expect(parseName('沙丘2（2024）IMAX').year).toBe(2024);
    expect(parseName('沙丘2（2024）IMAX').name).not.toContain('2024');
  });

  it('附加段只取正片', () => {
    expect(stripName('黑袍纠察队+V世代 1080p')).toBe('黑袍纠察队');
  });

  it('字母前缀不会吃掉英文片名', () => {
    expect(stripName('X-Men 1080p')).toBe('X Men');
  });

  it('剥空后回退原名', () => {
    expect(stripName('4K HDR')).toBe('4K HDR');
  });
});
