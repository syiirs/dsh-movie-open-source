--[[
  dsh-movie 播放进度回写（C 批：替代 watch_progress.ps1 + 常驻 watcher）

  由 apps/server/src/tools/play/start.ts 在起播前部署到
    <mpvConfigDir>/scripts/dsh-progress.lua
  并写好 %TEMP%\mpvplay-watch.txt（行格式，避免依赖 mp.utils 的 JSON 解析）：
    api=<服务端根地址>
    auth=<X-DSH-Token 令牌，可空>
    node=<node.exe 路径>
    send=<progress-send.mjs 路径>
    dav=<标题 dav>
    season=<季号，0 表示不分季>
    f=<url>\t<ep>\t<file>      （可多行）

  行为：
    file-loaded → 按 url 找到这一集的 dav/ep/file，开始采样 time-pos
    end-file(eof/stop/quit) / shutdown → 用整场最大时间点 POST <api>/api/progress
    同一 url 只回写一次；pos < 5 秒视为没看，不写

  注意：mpv v0.41 起 Lua 侧 mp.utils 为 nil，读写文件只能用 io/os。
  发请求走 `node progress-send.mjs <payload>`（不再依赖 curl.exe）；
  若上下文里没有 node/send（旧版 ctx），回退到 curl.exe。
]]

local msg = mp.msg

local POS_MIN = 5
local SAMPLE_SEC = 5

-- 调试：DSH_LUA_DEBUG=1 时把事件流写到 %TEMP%\dsh-lua.log
local DEBUG = os.getenv('DSH_LUA_DEBUG') == '1'
local function dbg(s)
  if not DEBUG then return end
  local fh = io.open((os.getenv('TEMP') or '.') .. '\\dsh-lua.log', 'a')
  if fh then
    fh:write(os.date('%H:%M:%S ') .. tostring(s) .. '\n')
    fh:close()
  end
end

local ctx = nil          -- { api, auth, dav, season, files = { {ep, file, url} } }
local cur = nil          -- 当前这一集 { ep, file, url }
local maxPos = 0
local durMax = 0         -- 播放中采到的 duration（end-file 时该属性已失效）
local posted = {}        -- url -> true
local timer = nil

local function tempPath(name)
  local tmp = os.getenv('TEMP') or os.getenv('TMP') or '.'
  return tmp .. '\\' .. name
end

local function loadCtx()
  local p = tempPath('mpvplay-watch.txt')
  local fh = io.open(p, 'r')
  if not fh then return nil end
  local o = { files = {} }
  for line in fh:lines() do
    local k, v = line:match('^([^=]+)=(.*)$')
    if k == 'api' then
      o.api = v
    elseif k == 'auth' then
      o.auth = v
    elseif k == 'node' then
      o.node = v
    elseif k == 'send' then
      o.send = v
    elseif k == 'dav' then
      o.dav = v
    elseif k == 'season' then
      o.season = tonumber(v) or 0
    elseif k == 'f' then
      local url, ep, file = v:match('^([^\t]*)\t([^\t]*)\t(.*)$')
      if url then
        table.insert(o.files, { url = url, ep = tonumber(ep) or 0, file = file })
      end
    end
  end
  fh:close()
  if not o.api or not o.dav then return nil end
  return o
end

local function basename(s)
  -- 同时认 / 和 \：WebDAV 是 URL，本地文件（测试/兜底）是 Windows 路径
  return (tostring(s):gsub('[/\\]+$', ''):match('([^/\\]+)$')) or ''
end

local function urlDecode(s)
  return (tostring(s):gsub('%%(%x%x)', function(h) return string.char(tonumber(h, 16)) end))
end

local function matchFile(path)
  if not ctx or type(ctx.files) ~= 'table' then return nil end
  for _, f in ipairs(ctx.files) do
    if f.url == path then return f end
  end
  -- 退路：比最后一段（解码后）
  local want = urlDecode(basename(path))
  for _, f in ipairs(ctx.files) do
    if urlDecode(basename(f.url)) == want then return f end
  end
  return nil
end

local function jstr(s)
  local t = tostring(s or '')
  t = t:gsub('\\', '\\\\'):gsub('"', '\\"'):gsub('[\r\n\t]', ' ')
  return '"' .. t .. '"'
end

local function jnum(n)
  local v = tonumber(n) or 0
  return string.format('%.1f', v)
end

local seq = 0

local function runSub(args)
  local ok, res = pcall(mp.command_native, {
    name = 'subprocess',
    args = args,
    playback_only = false,
    capture_stdout = true,
    capture_stderr = true,
  })
  if ok and res and res.status ~= nil then return tostring(res.status) end
  return 'err:' .. tostring(res)
end

local function post(payload)
  local body = '{'
  .. '"dav":' .. jstr(payload.dav)
  .. ',"season":' .. jnum(payload.season)
  .. ',"ep":' .. jnum(payload.ep)
  .. ',"pos":' .. jnum(payload.pos)
  .. ',"dur":' .. jnum(payload.dur)
  .. ',"file":' .. jstr(payload.file)
  .. '}'

  local url = tostring(ctx.api) .. '/api/progress'
  local status

  if ctx.node and ctx.node ~= '' and ctx.send and ctx.send ~= '' then
    -- C1：写 payload 文件 → node 发送（node 负责带 token 并删文件）
    seq = seq + 1
    local p = tempPath('dsh-progress-' .. tostring(os.time()) .. '-' .. tostring(seq) .. '.txt')
    local fh = io.open(p, 'w')
    if not fh then
      msg.warn('dsh: cannot write ' .. p)
      return
    end
    fh:write('url=' .. url .. '\n')
    fh:write('token=' .. tostring(ctx.auth or '') .. '\n')
    fh:write(body)
    fh:close()
    status = runSub({ ctx.node, ctx.send, p })
    if status ~= '0' then
      pcall(os.remove, p)
      msg.warn('dsh: progress send failed ' .. status .. ' (' .. p .. ')')
    end
  else
    -- 回退：旧 ctx 只有 api/auth，仍用系统 curl
    local curl = (os.getenv('SystemRoot') or 'C:\\Windows') .. '\\System32\\curl.exe'
    local args = {
      curl, '-s', '-m', '8', '-X', 'POST',
      '-H', 'Content-Type: application/json',
    }
    if ctx.auth and ctx.auth ~= '' then
      table.insert(args, '-H')
      table.insert(args, 'X-DSH-Token: ' .. tostring(ctx.auth))
    end
    table.insert(args, '--data-binary')
    table.insert(args, body)
    table.insert(args, url)
    status = runSub(args)
  end

  msg.info('dsh: progress ' .. tostring(payload.dav) .. ' ep=' .. tostring(payload.ep) ..
           ' pos=' .. tostring(payload.pos) .. ' -> ' .. tostring(status))
end

local function flush()
  if not (ctx and cur) then return end
  local key = cur.url or ''
  if posted[key] then return end
  if maxPos < POS_MIN then
    dbg('flush skip maxPos=' .. tostring(maxPos))
    return
  end
  local dur = durMax
  local d = mp.get_property_number('duration')
  if d and d > dur then dur = d end
  dbg('flush post ' .. tostring(cur.file) .. ' pos=' .. tostring(maxPos))
  posted[key] = true
  post({
    dav = ctx.dav,
    season = ctx.season,
    ep = cur.ep,
    pos = math.floor(maxPos * 10 + 0.5) / 10,
    dur = math.floor(dur * 10 + 0.5) / 10,
    file = cur.file or '',
  })
end

local function onLoad()
  dbg('file-loaded path=' .. tostring(mp.get_property('path')))
  cur = nil
  maxPos = 0
  durMax = 0
  ctx = ctx or loadCtx()
  if not ctx then
    msg.warn('dsh: no watch ctx')
    return
  end
  local path = mp.get_property('path') or ''
  local f = matchFile(path)
  if not f then
    msg.verbose('dsh: no match for ' .. tostring(path))
    return
  end
  cur = { ep = f.ep, file = f.file, url = path }
  if timer then timer:kill() end
  timer = mp.add_periodic_timer(SAMPLE_SEC, function()
    local p = mp.get_property_number('time-pos')
    if p and p > maxPos then maxPos = p end
    local d = mp.get_property_number('duration')
    if d and d > durMax then durMax = d end
  end)
end

-- mp.register_event 的回调只收一个 event 表（不是 name, event），别写成两个参数
local function onEnd(ev)
  local reason = (ev and ev.reason) or ''
  dbg('end-file reason=' .. tostring(reason) .. ' cur=' .. tostring(cur and cur.file) .. ' maxPos=' .. tostring(maxPos) .. ' durMax=' .. tostring(durMax))
  local p = mp.get_property_number('time-pos')
  if p and p > maxPos then maxPos = p end
  flush()
  if timer then timer:kill() timer = nil end
end

mp.register_event('file-loaded', onLoad)
mp.register_event('end-file', onEnd)
mp.register_event('shutdown', function()
  local p = mp.get_property_number('time-pos')
  if p and p > maxPos then maxPos = p end
  flush()
end)
