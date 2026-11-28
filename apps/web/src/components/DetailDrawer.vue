<script setup lang="ts">
/**
 * 详情抽屉：纯展示层。
 * 所有状态与动作都由 App.vue 通过 ctx 传入（ctx 里装的是 ref 与函数本身，
 * 解构后仍是同一批 ref，所以双向绑定与响应式都照常工作），
 * 组件内不持有业务状态，只负责渲染抽屉 DOM。
 */
import { collectionComplete, epBadge, formLabel } from '@shared';
import { computed, ref } from 'vue';
import { currentStat } from '../lib/stat.ts';
import type { DrawerCtx } from '../lib/drawer-ctx';

const props = defineProps<{ ctx: DrawerCtx }>();

// 画质下拉的展开态（纯 UI，不进 ctx）
const qOpen = ref(false);

const {
  // 数据与开关
  detail, cast, isLocal, refreshing, detecting,
  interpOn, interpBlocked, interpTip,
  comments, commentText, preview,
  introEdit, introStart, introEnd,
  editing, editTitle,
  askOpen, askMsg,
  activeGroup, groupList, curGroup, hasGroups, qualityLabel,
  chipsOpen, chipsOverflow, indStyle, recList,
  gsegRef, chipsRef,
  // 纯函数
  detailBg, coverUrl, thumbUrl, castText, fmtScore, fmtTime, qLabel, probeText,
  segLabel, groupHead, groupCover, groupYear, hasManyEps,
  variantsOf, hasVariants, fileForVariant,
  // 动作
  play, playFile, playGroup, playVariantEp, openDetail, goFetch,
  interpNow, toggleInterp,
  startRename, saveRename, coverCands, coverPick, coverBusy, matchCover,
  doRefresh, runRefresh,
  detectIntro, openIntroEdit, saveIntro,
  pickQuality, postComment, askAnswer,
  heroTitle, heroCover, heroBg, srcLabel, srcPath, curFileName,
  curMeta, curGenres, curOverview, ratingCards,
} = props.ctx

const libraryEpisodes = computed(() => detail.value?.inventory && detail.value.groups?.length > 1 ? epBadge(detail.value)?.text : '');

/** 当前这一部/一季的体积与文件数（切换时自动变） */
const curStat = computed(() => {
  const unwrap = (x: any) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
  const d: any = unwrap((props.ctx as any).detail);
  const g: any = unwrap((props.ctx as any).curGroup) || d?.groups?.[Number(unwrap((props.ctx as any).activeGroup)) || 0] || (d?.groups || [])[0];
  return currentStat(g, d?.kind);
});

import CastRow from './CastRow.vue';
</script>

<template>
  <div v-if="detail" class="detailpage" role="dialog" aria-modal="true" :aria-label="'详情：' + (detail.title || '')" @click.self="detail = null">
    <div class="dbg" :style="heroBg"></div>
    <button class="dback" aria-label="返回列表（Esc）" @click="detail = null">← 返回</button>
    <div class="dwrap">
      <div v-if="detail.__loading" class="loading">载入详情…</div>
      <template v-else>
        <div class="dhead">
          <div class="dposter"><img v-if="heroCover" :src="heroCover" alt="" /></div>
          <div class="dinfo">
            <h2>{{ heroTitle }}</h2>
            <div v-if="curStat" class="dsize">{{ curStat }}</div>
            <div class="dmeta">
        <span v-for="g in curGenres.slice(0, 4)" :key="g" class="dgenre">{{ g }}</span>
              <span v-if="groupYear(curGroup) || detail.year">{{ groupYear(curGroup) || detail.year }}</span>
              <span v-if="detail.region">{{ detail.region }}</span>
              <span v-if="detail.kind">{{ detail.kindLabel || formLabel(detail) }}</span>
              <span v-if="detail.runtime">{{ detail.runtime }} 分钟</span>
              <span v-if="detail.sizeGb">{{ detail.sizeGb }} GB</span>
              <span v-if="detail.dav" class="dsrc">{{ srcLabel }}</span>
              <span v-if="libraryEpisodes">收录 {{ libraryEpisodes }}</span>
              <span v-if="detail.inventory?.specials">特别篇 {{ detail.inventory.specials }} 个文件</span>
            </div>
            <div v-if="detail.director || detail.cast" class="dcred">
              <span v-if="detail.director">导演 {{ detail.director }}</span>
              <span v-if="detail.cast">主演 {{ castText(detail.cast) }}</span>
            </div>
            <div class="drate">
              <span v-for="(card, index) in ratingCards" :key="index" class="dsc">
                <span class="row1"><b>{{ fmtScore(card.value) || '—' }}</b><i v-if="card.label">{{ card.label }}</i></span>
                <span class="row2">{{ card.caption }}</span>
              </span>
            </div>
            <div class="dacts">
              <template v-if="detail._src === 'all'">
                <button class="btn solid" @click="goFetch(detail)">＋ 获取资源</button>
              </template>
              <template v-else>
                <button v-if="isLocal" class="btn solid" @click="curGroup && (detail.kind === '电影' || curGroup.type === 'special') ? playGroup(curGroup, interpNow()) : play(detail, interpNow())">▶ 播放</button>
                <button v-if="isLocal && curGroup?.type !== 'special' && detail.scope !== 'movie' && hasManyEps(detail)" class="btn ghost" @click="play(detail, interpNow())">⏭ 整季连播</button>
                <span v-if="!isLocal" class="dim" style="font-size:12.5px">播放需在主机上进行</span>
                <button class="btn ghost" @click="startRename">✎ 改名</button>
                <button v-if="!collectionComplete(detail)" class="btn ghost" :disabled="refreshing" @click="doRefresh">⟳ {{ refreshing ? '补全中…' : '一键补全' }}</button>
                <button v-if="detail.introEnd > detail.introStart" class="btn ghost on" @click="openIntroEdit"
                  :title="`片头 ${fmtTime(detail.introStart)}–${fmtTime(detail.introEnd)}，起播自动跳过，点此修改`">
                  ⏭ 片头 {{ fmtTime(detail.introEnd) }} 自动跳过
                </button>

                <button v-if="isLocal" class="isw" :class="{ on: interpOn, dis: interpBlocked }" :title="interpTip" @click="toggleInterp">
                  <span class="isw-l">补帧</span><span class="isw-t"><i></i></span>
                </button>
                <div v-if="curGroup && hasVariants(curGroup)" class="qwrap">
                  <button class="btn ghost qbtn" :class="{ on: qOpen }" @click="qOpen = !qOpen">
                    画质 · {{ qualityLabel || (variantsOf(curGroup)[0] && variantsOf(curGroup)[0].label) }} ▾
                  </button>
                  <div v-if="qOpen" class="qmenu">
                    <button
                      v-for="v in variantsOf(curGroup)"
                      :key="v.label"
                      class="qitem"
                      :class="{ on: v.label === qualityLabel }"
                      @click="pickQuality(v.label); qOpen = false"
                    >{{ v.label }}<i v-if="v.label === qualityLabel">✓</i></button>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>

        <CastRow v-if="cast.length" :items="cast" />
    <div v-if="curOverview" class="dintro dsec"><h3>简介</h3><p>{{ curOverview }}</p></div>

        <div v-if="introEdit" class="renamebox">
          <span class="rlab">片头</span>
          <input v-model="introStart" class="rinput num" type="number" step="0.5" placeholder="开始秒" />
          <span class="rlab">→</span>
          <input v-model="introEnd" class="rinput num" type="number" step="0.5" placeholder="结束秒" />
          <button class="btn solid" @click="saveIntro">保存</button>
          <button class="btn ghost" @click="introEdit = false">取消</button>
        </div>

        <div v-if="editing" class="rmask" @click.self="editing = false">
        <div class="renamebox rmodal">
          <div class="rnrow">
            <input v-model="editTitle" class="rinput" placeholder="输入新的片名" @keyup.enter="saveRename" />
            <button class="btn ghost" :disabled="coverBusy" @click="matchCover">{{ coverBusy ? '匹配中…' : '匹配封面' }}</button>
          </div>
          <div v-if="coverCands.length" class="covers">
            <img
              v-for="c in coverCands"
              :key="c.id"
              class="covpick"
              :class="{ on: coverPick === c.cover }"
              :src="'/img?u=' + encodeURIComponent(c.cover)"
              :title="c.name + (c.year ? ' (' + c.year + ')' : '')"
              @click="coverPick = c.cover"
            />
          </div>
          <div class="rnrow">
            <button class="btn solid" @click="saveRename">保存</button>
            <button class="btn ghost" @click="editing = false">取消</button>
          </div>
        </div>
        </div>

        <div v-if="preview" class="pvbox">
          <h3>补全预览</h3>
          <div class="pvrow"><span>网盘现有<span v-if="preview.old?.probeCount">（{{ preview.old.probeCount }} 个文件有实测）</span></span><b>{{ qLabel(preview.old?.quality) }} · {{ preview.old?.collected ?? preview.old?.eps ?? '—' }} {{ preview.old?.unit || '集' }}</b></div>
          <div class="pvrow"><span>候选标题标注</span><b>{{ qLabel(preview.cand?.quality) }}<template v-if="preview.old?.unit !== '部' && preview.cand?.eps"> · {{ preview.cand.eps }} 集</template></b></div>
          <div v-if="preview.cand?.text" class="pvtext">{{ preview.cand.text }}</div>
          <div v-if="preview.old?.quality === '4K' && preview.cand?.quality !== '4K'" class="pvwarn">⚠ 候选暂未确认达到 4K，实际画质以探测结果为准</div>
          <div class="pvacts">
            <button class="btn solid" :disabled="refreshing || !preview.cand?.link" @click="runRefresh">开始补全</button>
            <button class="btn ghost" @click="preview = null">取消</button>
          </div>
        </div>

        <template
          v-if="hasGroups && (groupList.length > 1 || (curGroup && ((curGroup.eps && curGroup.eps.length) || (curGroup.files && curGroup.files.length > 1))))"
        >
          <div class="gblock dsec" :class="{ 'gblock-single': groupList.length <= 1 }">
            <div class="gseg" v-if="groupList.length > 1" ref="gsegRef">
              <span class="gind" :style="{ transform: indStyle.transform, width: indStyle.width }"></span>
              <button
                v-for="(g, gi) in groupList"
                :key="gi"
                class="gsw"
                :class="{ on: gi === activeGroup }"
                @click="activeGroup = gi"
              >{{ (((ctx as any).segLabelX) || ctx.segLabel)(g) }}</button>
            </div>

            <div v-if="curGroup && detail.kind !== '电影'" class="gcard">
              <div class="gcover">
                <img v-if="groupCover(curGroup)" :src="groupCover(curGroup)" alt="" loading="lazy" />
                <i v-else></i>
              </div>
              <div class="ginfo">
                <div class="gname">{{ groupHead(curGroup) }}</div>
                <div class="gmeta">
                  <span v-if="curGroup.count">{{ curGroup.count }} 个文件</span>
                  <span v-if="curGroup.sizeGB"> · {{ curGroup.sizeGB }} GB</span>
                  <span v-if="groupYear(curGroup)"> · {{ groupYear(curGroup) }}</span>
                </div>
                <div class="gtags">
                  <span v-if="detail.kind" class="gtag">{{ detail.kindLabel || formLabel(detail) }}</span>
                  <span v-for="gname in (curGenres.slice(0, 4))" :key="gname" class="gtag">{{ gname }}</span>
                </div>
                <div class="chips" :class="{ open: chipsOpen, over: chipsOverflow }" ref="chipsRef">
                  <button v-for="ep in (curGroup.eps || [])" :key="ep" class="epchip"
                    :title="probeText(fileForVariant(curGroup, ep))" @click="playVariantEp(curGroup, ep)">{{ String(ep).padStart(2, '0') }}</button>
                </div>
                <div v-if="!(curGroup.eps && curGroup.eps.length)" class="gplay">
                  <button class="btn solid" @click="playGroup(curGroup, interpNow())">▶ 播放</button>
                </div>
                <div v-if="curGroup.files && curGroup.files.length > 1 && !(curGroup.eps && curGroup.eps.length) && !hasVariants(curGroup)" class="flist">
                  <button v-for="f in curGroup.files" :key="f.path || f.n" class="fchip" :title="probeText(f)" @click="playFile(detail, f.path || f.n, interpNow())">
                    {{ f.n }}
                  </button>
                </div>
                <button v-if="chipsOverflow" class="gmore" @click="chipsOpen = !chipsOpen">
                  {{ chipsOpen ? '收起 ▴' : '展开全部 ' + (curGroup.eps || []).length + ' 集 ▾' }}
                </button>
              </div>
            </div>
          </div>
        </template>

        <div v-if="recList.length" class="recs dsec">
          <h3>相关推荐 <span class="dim">同类型高分</span></h3>
          <div class="recrow">
            <button v-for="r in recList" :key="r.dav || r.id" class="rcard" @click="openDetail(r)">
              <span class="rposter">
                <img v-if="thumbUrl(r)" :src="thumbUrl(r)" alt="" loading="lazy" />
                <i v-else></i>
              </span>
              <b>{{ r.title }}</b>
              <em>{{ [r.year, r.score ? '★' + fmtScore(r.score) : ''].filter(Boolean).join(' · ') }}</em>
            </button>
          </div>
        </div>

        <div class="cmtbox dsec">
          <h3>评论 <span class="dim">{{ comments.length }} 条</span></h3>
          <div v-if="comments.length" class="cmtlist">
            <div v-for="c in comments" :key="c.id" class="cmtrow">
              <div class="cm"><b>{{ c.user || '我' }}</b><span>{{ (c.ts || '').slice(0, 16) }}</span></div>
              <p>{{ c.text }}</p>
            </div>
          </div>
          <div v-else class="cmtempty">还没有评论</div>
          <div class="cmtbar">
            <input v-model="commentText" class="cinput" placeholder="写一条评论…" @keyup.enter="postComment" />
            <button class="btn solid" @click="postComment">发表</button>
          </div>
        </div>
        <div v-if="askOpen" class="askwrap">
          <div class="askbox">
            <p>{{ askMsg }}</p>
            <div class="askact">
              <button class="btn ghost" @click="askAnswer(false)">取消</button>
              <button class="btn solid" @click="askAnswer(true)">继续开启</button>
            </div>
          </div>
        </div>
        <div v-if="srcPath" class="dfoot dsec">
          <h3>来源 <span class="dim">网盘目录</span></h3>
          <div class="dpath"><b>{{ srcLabel }}</b><span class="dpath1">{{ srcPath }}</span></div>
          <div class="dfile"><span class="dim">当前文件</span><code>{{ curFileName || ((curGroup && curGroup.files && curGroup.files.length > 1) ? '（本组多个文件，播放时按集选择）' : '（暂无文件信息）') }}</code></div>
        </div>
      </template>
    </div>
  </div>
</template>
