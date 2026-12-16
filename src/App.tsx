import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import mqtt, { type MqttClient } from 'mqtt'
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  AudioLines,
  Battery,
  Bot,
  CalendarDays,
  Check,
  Clock3,
  Cloud,
  Gamepad2,
  Lightbulb,
  ListMusic,
  MessageCircle,
  Mic,
  Music2,
  Power,
  RefreshCw,
  RotateCw,
  Send,
  Settings2,
  Smile,
  Square,
  Speaker,
  Terminal,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import './App.css'

type TabId = 'drive' | 'chat' | 'audio' | 'schedule' | 'system'
type ConnectionState = 'disconnected' | 'connecting' | 'connected'
type AppConfig = { broker: string; prefix: string; username: string; password: string }
type LogEntry = { time: string; message: string; kind: 'info' | 'success' | 'error' | 'command' }
type Telemetry = {
  state_vi?: string
  state?: string
  battery?: number
  ip?: string
  distance_cm?: number
  uptime?: number
  free_ram?: number
  volume?: number
}
type ChatMessage = { role: string; content: string }
type Schedule = { id: string | number; title?: string; time?: string; scheduled_at?: number; repeat?: string }
type Ack = { cmd?: string; status?: string; message?: string; data?: unknown }

const DEFAULT_CONFIG: AppConfig = {
  broker: 'wss://broker.emqx.io:8084/mqtt',
  prefix: '',
  username: '',
  password: '',
}
const CONFIG_KEY = 'xiaozhi_remote_mqtt'
const BROKERS = [
  { name: 'EMQX Public · WSS (đề xuất)', url: 'wss://broker.emqx.io:8084/mqtt' },
  { name: 'EMQX Public · WS', url: 'ws://broker.emqx.io:8083/mqtt' },
  { name: 'HiveMQ Public · WSS', url: 'wss://broker.hivemq.com:8884/mqtt' },
]
const tabs: { id: TabId; label: string; icon: LucideIcon }[] = [
  { id: 'drive', label: 'Điều khiển xe', icon: Gamepad2 },
  { id: 'chat', label: 'Chat & Cảm xúc', icon: MessageCircle },
  { id: 'audio', label: 'Âm thanh & Nhạc', icon: Music2 },
  { id: 'schedule', label: 'Lịch biểu', icon: CalendarDays },
  { id: 'system', label: 'Hệ thống & Log', icon: Terminal },
]
const emotions = [
  ['neutral', 'Bình thường', '😐'],
  ['happy', 'Vui vẻ', '😄'],
  ['sad', 'Buồn', '😢'],
  ['angry', 'Tức giận', '😠'],
  ['sleepy', 'Buồn ngủ', '😴'],
  ['loving', 'Yêu thích', '😍'],
  ['surprised', 'Ngạc nhiên', '😲'],
  ['thinking', 'Suy nghĩ', '🤔'],
]

function cleanPrefix(value: string) {
  return value.trim().replace(/^\/+|\/+$/g, '')
}

function readConfig(): AppConfig {
  try {
    const saved = localStorage.getItem(CONFIG_KEY)
    if (saved) return { ...DEFAULT_CONFIG, ...JSON.parse(saved) as Partial<AppConfig> }
  } catch (error) {
    console.error('Unable to read saved MQTT configuration', error)
  }
  return DEFAULT_CONFIG
}

function App() {
  const [config, setConfig] = useState<AppConfig>(() => {
    const saved = readConfig()
    const params = new URLSearchParams(window.location.search)
    const broker = params.get('broker')
    const prefix = params.get('prefix')
    return {
      ...saved,
      ...(broker ? { broker } : {}),
      ...(prefix ? { prefix: cleanPrefix(prefix) } : {}),
    }
  })
  const [draft, setDraft] = useState<AppConfig>(config)
  const [activeTab, setActiveTab] = useState<TabId>('drive')
  const [connection, setConnection] = useState<ConnectionState>('disconnected')
  const [deviceOnline, setDeviceOnline] = useState<boolean | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null)
  const [telemetry, setTelemetry] = useState<Telemetry>({})
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [duration, setDuration] = useState('1000')
  const [volume, setVolume] = useState(50)
  const [chatText, setChatText] = useState('')
  const [chat, setChat] = useState<ChatMessage[]>([])
  const [musicUrl, setMusicUrl] = useState('')
  const [songs, setSongs] = useState<{ name: string; url: string }[]>([])
  const [selectedSong, setSelectedSong] = useState('')
  const [scheduleTitle, setScheduleTitle] = useState('')
  const [scheduleTime, setScheduleTime] = useState('')
  const [scheduleRepeat, setScheduleRepeat] = useState('once')
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [wifiNetworks, setWifiNetworks] = useState<string[] | null>(null)
  const [quickPrefix, setQuickPrefix] = useState(config.prefix)
  const clientRef = useRef<MqttClient | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const initialConfig = useRef(config)

  const addLog = useCallback((message: string, kind: LogEntry['kind'] = 'info') => {
    setLogs((current) => [...current.slice(-99), {
      time: new Date().toLocaleTimeString('vi-VN'),
      message,
      kind,
    }])
  }, [])

  const notify = useCallback((text: string, error = false) => {
    setToast({ text, error })
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 3000)
  }, [])

  const sendCommand = useCallback((command: Record<string, unknown>, silent = false) => {
    const client = clientRef.current
    if (!client || !client.connected) {
      if (!silent) notify('Chưa kết nối MQTT Broker', true)
      return false
    }
    const payload = JSON.stringify({ id: Date.now().toString(36), ...command })
    client.publish(`${config.prefix}/cmd`, payload, { qos: 0 }, (error) => {
      if (error) {
        addLog(`Publish error: ${error.message}`, 'error')
        notify(`Không gửi được lệnh: ${error.message}`, true)
      }
    })
    addLog(`CMD → ${payload}`, 'command')
    return true
  }, [addLog, config.prefix, notify])

  const handleAck = useCallback((ack: Ack) => {
    if (ack.status !== 'ok') {
      notify(ack.message || 'Lệnh thất bại', true)
      return
    }
    if (['ping', 'get_state', 'get_info'].includes(ack.cmd || '') && ack.data) {
      const data = ack.data as Telemetry
      setTelemetry(data)
      if (typeof data.volume === 'number') setVolume(data.volume)
    } else if (ack.cmd === 'chat_history' && Array.isArray(ack.data)) {
      setChat(ack.data as ChatMessage[])
    } else if (ack.cmd === 'schedule_list' && Array.isArray(ack.data)) {
      setSchedules(ack.data as Schedule[])
    } else if (ack.cmd === 'wifi_list' && Array.isArray(ack.data)) {
      setWifiNetworks((ack.data as { ssid?: string }[]).map((network) => network.ssid || ''))
    } else if (ack.cmd === 'schedule_add' || ack.cmd === 'schedule_delete') {
      notify(ack.message || 'Đã cập nhật lịch')
      sendCommand({ cmd: 'schedule_list' }, true)
    }
  }, [notify, sendCommand])

  const disconnect = useCallback(() => {
    const client = clientRef.current
    clientRef.current = null
    if (client) client.end(true)
    setConnection('disconnected')
    setDeviceOnline(null)
  }, [])

  const connect = useCallback((nextConfig = config) => {
    const prefix = cleanPrefix(nextConfig.prefix)
    if (!prefix) {
      notify('Vui lòng nhập Topic Prefix (vd: xiaozhi/a1b2c3)', true)
      return
    }
    if (!/^wss?:\/\//i.test(nextConfig.broker.trim())) {
      notify('Broker URL phải bắt đầu bằng ws:// hoặc wss://', true)
      return
    }
    disconnect()
    const normalized = { ...nextConfig, prefix }
    setConfig(normalized)
    setQuickPrefix(prefix)
    setConnection('connecting')
    addLog(`Đang kết nối ${normalized.broker} · ${prefix}`, 'info')
    const client = mqtt.connect(normalized.broker, {
      clientId: `xiaozhi-app-${Math.random().toString(16).slice(2, 8)}`,
      clean: true,
      reconnectPeriod: 4000,
      connectTimeout: 10000,
      ...(normalized.username ? { username: normalized.username } : {}),
      ...(normalized.password ? { password: normalized.password } : {}),
    })
    clientRef.current = client
    client.on('connect', () => {
      if (clientRef.current !== client) return
      setConnection('connected')
      setDeviceOnline(null)
      addLog('Đã kết nối MQTT Broker', 'success')
      client.subscribe([`${prefix}/status`, `${prefix}/state`, `${prefix}/ack`], (error) => {
        if (error) {
          addLog(`Subscribe error: ${error.message}`, 'error')
          notify(`Không đăng ký được topic: ${error.message}`, true)
          return
        }
        client.publish(`${prefix}/cmd`, JSON.stringify({ id: Date.now().toString(36), cmd: 'ping' }))
      })
    })
    client.on('reconnect', () => {
      if (clientRef.current === client) {
        setConnection('connecting')
        addLog('Đang kết nối lại...', 'info')
      }
    })
    client.on('offline', () => {
      if (clientRef.current === client) {
        setConnection('disconnected')
        addLog('MQTT Broker offline', 'error')
      }
    })
    client.on('error', (error) => {
      if (clientRef.current === client) {
        addLog(`MQTT error: ${error.message}`, 'error')
        notify(`Lỗi MQTT: ${error.message}`, true)
      }
    })
    client.on('message', (topic, payload) => {
      if (clientRef.current !== client) return
      const message = payload.toString()
      if (topic === `${prefix}/status`) {
        const online = message.trim() === 'online'
        setDeviceOnline(online)
        addLog(`STATUS: ${message}`, online ? 'success' : 'error')
        return
      }
      try {
        const data = JSON.parse(message) as Telemetry & Ack
        if (topic === `${prefix}/state`) {
          setTelemetry(data)
          setDeviceOnline(true)
          if (typeof data.volume === 'number') setVolume(data.volume)
        } else {
          addLog(`ACK [${data.cmd || ''}]: ${message}`, data.status === 'ok' ? 'success' : 'error')
          handleAck(data)
        }
      } catch {
        addLog(`RAW (${topic}): ${message}`)
      }
    })
  }, [addLog, config, disconnect, handleAck, notify])

  const connectOnStartup = useRef(connect)

  useEffect(() => {
    if (initialConfig.current.prefix) connectOnStartup.current(initialConfig.current)
  }, [])

  useEffect(() => {
    fetch('https://api.github.com/repos/tomhumvlog-dotcom/xiaozhi-music/git/trees/main?recursive=1')
      .then((response) => {
        if (!response.ok) throw new Error(`GitHub returned ${response.status}`)
        return response.json() as Promise<{ tree?: { path: string }[] }>
      })
      .then((data) => {
        const available = (data.tree || [])
          .filter((file) => /\.(ogg|opus)$/i.test(file.path))
          .map((file) => ({
            name: file.path,
            url: `https://raw.githubusercontent.com/tomhumvlog-dotcom/xiaozhi-music/main/${file.path}`,
          }))
        setSongs(available)
      })
      .catch((error: unknown) => {
        addLog(`Không tải được kho nhạc: ${error instanceof Error ? error.message : String(error)}`, 'error')
      })
    return () => {
      const client = clientRef.current
      clientRef.current = null
      if (client) client.end(true)
      if (toastTimer.current) clearTimeout(toastTimer.current)
    }
  }, [addLog])

  const saveAndConnect = () => {
    const next = { ...draft, prefix: cleanPrefix(draft.prefix), broker: draft.broker.trim() }
    if (!next.broker || !next.prefix) {
      notify('Cần nhập Broker URL và Topic Prefix', true)
      return
    }
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(next))
    } catch (error) {
      notify(`Không lưu được cấu hình: ${error instanceof Error ? error.message : String(error)}`, true)
      return
    }
    setConfig(next)
    setQuickPrefix(next.prefix)
    setModalOpen(false)
    connect(next)
  }

  const quickConnect = () => {
    const next = { ...config, prefix: cleanPrefix(quickPrefix) }
    setDraft(next)
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(next))
    } catch (error) {
      notify(`Không lưu được cấu hình: ${error instanceof Error ? error.message : String(error)}`, true)
      return
    }
    connect(next)
  }

  const changeTab = (tab: TabId) => {
    setActiveTab(tab)
    if (tab === 'chat' && connection === 'connected') sendCommand({ cmd: 'chat_history' }, true)
    if (tab === 'schedule' && connection === 'connected') sendCommand({ cmd: 'schedule_list' }, true)
  }

  const sendChat = () => {
    const text = chatText.trim()
    if (!text) return
    if (sendCommand({ cmd: 'chat_text', text })) {
      setChatText('')
      notify('Đã gửi tin nhắn')
      window.setTimeout(() => sendCommand({ cmd: 'chat_history' }, true), 1500)
    }
  }

  const sendVolume = (value: number) => sendCommand({ cmd: 'volume', volume: value })

  const addSchedule = () => {
    if (!scheduleTitle.trim() || !scheduleTime) {
      notify('Nhập nội dung và thời gian', true)
      return
    }
    if (sendCommand({
      cmd: 'schedule_add',
      title: scheduleTitle.trim(),
      time: scheduleTime.replace('T', ' ').slice(0, 16),
      repeat: scheduleRepeat,
    })) setScheduleTitle('')
  }

  const uptime = Math.floor((telemetry.uptime || 0) / 3600)
  const uptimeMinutes = Math.floor(((telemetry.uptime || 0) % 3600) / 60)
  const ram = telemetry.free_ram ? `${Math.round(telemetry.free_ram / 1024)} KB` : ''

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark"><Bot size={23} /></div>
            <div>
              <div className="brand-name">XIAOZHI <span>REMOTE APP</span></div>
              <div className="brand-prefix">{config.prefix || 'Chưa kết nối'}</div>
            </div>
          </div>
          <div className="header-actions">
            <span className={`status-pill broker-${connection}`}>
              <i /> {connection === 'connected' ? 'Broker: Đã kết nối' : connection === 'connecting' ? 'Đang kết nối...' : 'Broker: Ngắt'}
            </span>
            <span className={`status-pill device-${deviceOnline === true ? 'online' : deviceOnline === false ? 'offline' : 'unknown'}`}>
              <i /> Robot: {deviceOnline === true ? 'Online' : deviceOnline === false ? 'Offline' : '--'}
            </span>
            <button className="icon-button" aria-label="Cài đặt MQTT" onClick={() => { setDraft(config); setModalOpen(true) }}>
              <Settings2 size={17} />
            </button>
          </div>
        </div>
      </header>

      <main className="main-content">
        {connection !== 'connected' && (
          <section className="connect-banner">
            <div className="connect-copy">
              <strong>Kết nối điều khiển qua MQTT Broker</strong>
              <span>Nhập <code>Topic Prefix</code> (VD: <code>xiaozhi/a1b2c3</code>)</span>
            </div>
            <div className="connect-form">
              <input aria-label="Topic Prefix" value={quickPrefix} onChange={(event) => setQuickPrefix(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') quickConnect() }} placeholder="xiaozhi/xxxxxx" />
              <button className="button button-primary" onClick={quickConnect}><Cloud size={15} /> Kết nối</button>
            </div>
          </section>
        )}

        <section className="telemetry-grid" aria-label="Trạng thái thiết bị">
          <TelemetryCard label="Trạng thái" value={telemetry.state_vi || telemetry.state || '--'} icon={Activity} />
          <TelemetryCard label="Pin / Nguồn" value={typeof telemetry.battery === 'number' ? (telemetry.battery >= 0 ? `${telemetry.battery}%` : 'Cắm nguồn') : '--'} icon={Battery} />
          <TelemetryCard label="IP Nội bộ" value={telemetry.ip || '--'} icon={Wifi} mono />
          <TelemetryCard label="Khoảng cách" value={telemetry.distance_cm && telemetry.distance_cm > 0 ? `${telemetry.distance_cm} cm` : '--'} icon={Activity} />
          <TelemetryCard label="Uptime / RAM" value={`${uptime}h ${uptimeMinutes}m${ram ? ` · ${ram}` : ''}`} icon={Clock3} />
        </section>

        <nav className="tab-bar" aria-label="Các chức năng">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} className={`tab-button ${activeTab === id ? 'active' : ''}`} onClick={() => changeTab(id)}>
              <Icon size={16} /> {label}
            </button>
          ))}
        </nav>

        {activeTab === 'drive' && (
          <section className="content-grid drive-grid">
            <Panel title="Điều khiển di chuyển" icon={Gamepad2} trailing={
              <label className="duration-control">Thời lượng
                <select value={duration} onChange={(event) => setDuration(event.target.value)}>
                  <option value="300">0.3s</option><option value="500">0.5s</option><option value="1000">1s</option><option value="2000">2s</option><option value="5000">5s</option>
                </select>
              </label>
            }>
              <div className="dpad">
                <DriveButton className="purple" icon={RotateCw} label="Lắc lư" action="wiggle" sendCommand={sendCommand} duration={duration} />
                <DriveButton className="green" icon={ArrowUp} label="Tiến" action="forward" sendCommand={sendCommand} duration={duration} />
                <DriveButton className="indigo" icon={RotateCw} label="Quay 360°" action="turn_around" sendCommand={sendCommand} duration={duration} />
                <DriveButton className="blue" icon={ArrowLeft} label="Trái" action="left" sendCommand={sendCommand} duration={duration} />
                <DriveButton className="red" icon={Square} label="Dừng" action="stop" sendCommand={sendCommand} duration={duration} />
                <DriveButton className="blue" icon={ArrowRight} label="Phải" action="right" sendCommand={sendCommand} duration={duration} />
                <span />
                <DriveButton className="amber" icon={ArrowDown} label="Lùi" action="backward" sendCommand={sendCommand} duration={duration} />
                <span />
              </div>
            </Panel>
            <Panel title="Đèn, còi & thao tác nhanh" icon={Zap}>
              <div className="quick-actions">
                <ActionButton icon={Lightbulb} label="Bật đèn" tone="yellow" onClick={() => sendCommand({ cmd: 'light', on: true })} />
                <ActionButton icon={Lightbulb} label="Tắt đèn" onClick={() => sendCommand({ cmd: 'light', on: false })} />
                <ActionButton icon={AudioLines} label="Bấm còi" tone="orange" onClick={() => sendCommand({ cmd: 'horn' })} />
                <ActionButton icon={Mic} label="Đánh thức Mic" tone="cyan" onClick={() => sendCommand({ cmd: 'chat_toggle' })} />
                <ActionButton icon={VolumeX} label="Dừng tiếng" tone="red" onClick={() => sendCommand({ cmd: 'stop_audio' })} />
                <ActionButton icon={RefreshCw} label="Cập nhật" tone="green" onClick={() => sendCommand({ cmd: 'ping' })} />
              </div>
              <VolumeControl volume={volume} onChange={setVolume} onCommit={sendVolume} />
            </Panel>
          </section>
        )}

        {activeTab === 'chat' && (
          <section className="content-grid chat-grid">
            <Panel className="chat-panel" title="Trò chuyện từ xa" icon={MessageCircle} trailing={<button className="button button-muted compact" onClick={() => sendCommand({ cmd: 'chat_history' })}><RefreshCw size={14} /> Tải lịch sử</button>}>
              <div className="chat-box">
                {chat.length ? chat.map((message, index) => <div key={`${index}-${message.role}`} className={`chat-message ${message.role}`}>{message.content}</div>) : <div className="empty-state">Tải lịch sử hoặc gửi tin nhắn bên dưới</div>}
              </div>
              <form className="chat-compose" onSubmit={(event) => { event.preventDefault(); sendChat() }}>
                <input value={chatText} onChange={(event) => setChatText(event.target.value)} placeholder="Nhập câu muốn XiaoZhi trả lời..." />
                <button className="button button-primary send-button" aria-label="Gửi tin nhắn"><Send size={16} /></button>
              </form>
            </Panel>
            <Panel title="Màn hình & cảm xúc" icon={Smile}>
              <div className="subsection-title">Chế độ hiển thị OLED</div>
              <div className="two-actions">
                <ActionButton label="Sinh động" tone="blue" onClick={() => sendCommand({ cmd: 'display_mode', mode: 'animated', interval_ms: 4000 })} />
                <ActionButton label="Mặc định" onClick={() => sendCommand({ cmd: 'display_mode', mode: 'default' })} />
              </div>
              <div className="subsection-title section-gap">Đổi cảm xúc</div>
              <div className="emotion-grid">
                {emotions.map(([emotion, label, emoji]) => <button key={emotion} onClick={() => sendCommand({ cmd: 'emotion', emotion })}><span>{emoji}</span>{label}</button>)}
              </div>
            </Panel>
          </section>
        )}

        {activeTab === 'audio' && (
          <Panel className="audio-panel" title="Âm thanh & nhạc" icon={Speaker}>
            <VolumeControl volume={volume} onChange={setVolume} onCommit={sendVolume} />
            <div className="form-section">
              <h3>Phát nhạc từ URL <span>(OGG / Opus)</span></h3>
              <div className="inline-form">
                <input value={musicUrl} onChange={(event) => setMusicUrl(event.target.value)} placeholder="https://.../song.ogg" />
                <button className="button button-primary" onClick={() => musicUrl.trim() ? sendCommand({ cmd: 'play', url: musicUrl.trim() }) && notify('Đang phát nhạc...') : notify('Nhập URL bài hát', true)}><AudioLines size={15} /> Phát</button>
                <button className="button button-muted" onClick={() => sendCommand({ cmd: 'stop_audio' })}><VolumeX size={15} /> Dừng</button>
              </div>
            </div>
            <div className="form-section">
              <h3>Kho nhạc GitHub <span>tomhumvlog-dotcom/xiaozhi-music</span></h3>
              <div className="inline-form">
                <select value={selectedSong} onChange={(event) => setSelectedSong(event.target.value)}>
                  <option value="">{songs.length ? '-- Chọn bài hát --' : 'Đang tải hoặc không tải được danh sách'}</option>
                  {songs.map((song) => <option key={song.url} value={song.url}>{song.name}</option>)}
                </select>
                <button className="button button-primary" aria-label="Phát bài đã chọn" onClick={() => selectedSong ? sendCommand({ cmd: 'play', url: selectedSong }) && notify('Đang phát nhạc từ GitHub...') : notify('Chọn bài hát', true)}><ListMusic size={16} /> Phát</button>
              </div>
            </div>
          </Panel>
        )}

        {activeTab === 'schedule' && (
          <Panel title="Lịch nhắc nhở" icon={CalendarDays} trailing={<button className="button button-muted compact" onClick={() => sendCommand({ cmd: 'schedule_list' })}><RefreshCw size={14} /> Tải danh sách</button>}>
            <div className="schedule-form">
              <input value={scheduleTitle} onChange={(event) => setScheduleTitle(event.target.value)} placeholder="Nội dung nhắc nhở..." />
              <input type="datetime-local" value={scheduleTime} onChange={(event) => setScheduleTime(event.target.value)} />
              <select value={scheduleRepeat} onChange={(event) => setScheduleRepeat(event.target.value)}>
                <option value="once">Một lần</option><option value="daily">Hàng ngày</option><option value="weekly">Hàng tuần</option>
              </select>
              <button className="button button-primary" onClick={addSchedule}>Thêm</button>
            </div>
            <div className="schedule-list">
              {schedules.length ? schedules.map((item) => {
                const time = item.time || (item.scheduled_at ? new Date(item.scheduled_at * 1000).toLocaleString('vi-VN') : '')
                return <div className="schedule-item" key={item.id}>
                  <div><strong>{item.title || 'Nhắc nhở'}</strong><span>{time} · {item.repeat || 'once'}</span></div>
                  <button className="icon-button danger-icon" aria-label="Xóa lịch" onClick={() => sendCommand({ cmd: 'schedule_delete', schedule_id: Number(item.id) })}><Trash2 size={16} /></button>
                </div>
              }) : <div className="empty-box">Nhấn “Tải danh sách” để xem lịch biểu trên mạch</div>}
            </div>
          </Panel>
        )}

        {activeTab === 'system' && (
          <div className="system-content">
            <Panel title="Hệ thống & thiết bị" icon={Terminal} trailing={<div className="system-actions">
              <button className="button button-muted compact" onClick={() => sendCommand({ cmd: 'wifi_list' })}><Wifi size={14} /> Wi-Fi đã lưu</button>
              <button className="button button-danger compact" onClick={() => { if (window.confirm('Khởi động lại XiaoZhi?')) sendCommand({ cmd: 'reboot' }) }}><Power size={14} /> Khởi động lại</button>
            </div>}>
              <p className="panel-caption">Quản lý từ xa qua MQTT</p>
            </Panel>
            {wifiNetworks && <Panel title="Wi-Fi đã lưu" icon={Wifi}>
              <div className="wifi-list">{wifiNetworks.length ? wifiNetworks.map((ssid, index) => <span key={`${ssid}-${index}`}>{ssid}</span>) : <span className="muted-text">Không có Wi-Fi đã lưu</span>}</div>
            </Panel>}
            <Panel title="Nhật ký MQTT" icon={Terminal} trailing={<button className="text-button" onClick={() => setLogs([])}>Xóa log</button>}>
              <div className="log-box">{logs.map((entry, index) => <div key={`${entry.time}-${index}`} className={`log-${entry.kind}`}><time>{entry.time}</time>{entry.message}</div>)}</div>
            </Panel>
          </div>
        )}
      </main>

      {modalOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModalOpen(false) }}>
        <section className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
          <div className="modal-heading"><h2 id="settings-title"><Settings2 size={19} /> Cấu hình kết nối MQTT</h2><button className="icon-button" aria-label="Đóng" onClick={() => setModalOpen(false)}><X size={18} /></button></div>
          <label className="field-label">Preset Broker công cộng
            <select value={BROKERS.some((broker) => broker.url === draft.broker) ? draft.broker : ''} onChange={(event) => { if (event.target.value) setDraft({ ...draft, broker: event.target.value }) }}>
              {BROKERS.map((broker) => <option key={broker.url} value={broker.url}>{broker.name}</option>)}<option value="">Tùy chỉnh...</option>
            </select>
          </label>
          <label className="field-label">WebSocket Broker URL<input value={draft.broker} onChange={(event) => setDraft({ ...draft, broker: event.target.value })} placeholder="wss://broker.example.com:8084/mqtt" /></label>
          <label className="field-label">Topic Prefix của Robot<input value={draft.prefix} onChange={(event) => setDraft({ ...draft, prefix: event.target.value })} placeholder="xiaozhi/xxxxxx" /></label>
          <div className="credentials-grid">
            <label className="field-label">Username<input value={draft.username} onChange={(event) => setDraft({ ...draft, username: event.target.value })} placeholder="Tùy chọn" /></label>
            <label className="field-label">Password<input type="password" value={draft.password} onChange={(event) => setDraft({ ...draft, password: event.target.value })} placeholder="Tùy chọn" /></label>
          </div>
          <div className="modal-actions"><button className="button button-primary grow" onClick={saveAndConnect}><Check size={16} /> Lưu & Kết nối</button><button className="button button-muted" onClick={() => { disconnect(); setModalOpen(false) }}>Ngắt</button></div>
        </section>
      </div>}

      {toast && <div className={`toast ${toast.error ? 'toast-error' : ''}`} role="status">{toast.error ? <X size={15} /> : <Check size={15} />}{toast.text}</div>}
    </div>
  )
}

function Panel({ title, icon: Icon, trailing, className = '', children }: {
  title: string
  icon: LucideIcon
  trailing?: React.ReactNode
  className?: string
  children: ReactNode
}) {
  return <section className={`panel ${className}`}>
    <div className="panel-heading"><h2><Icon size={17} />{title}</h2>{trailing}</div>
    {children}
  </section>
}

function TelemetryCard({ label, value, icon: Icon, mono = false }: { label: string; value: string; icon: LucideIcon; mono?: boolean }) {
  return <div className="telemetry-card"><div className="telemetry-label"><Icon size={13} />{label}</div><strong className={mono ? 'mono' : ''} title={value}>{value}</strong></div>
}

function DriveButton({ className, icon: Icon, label, action, sendCommand, duration }: {
  className: string
  icon: LucideIcon
  label: string
  action: string
  sendCommand: (command: Record<string, unknown>) => boolean
  duration: string
}) {
  return <button className={`drive-button ${className}`} onClick={() => sendCommand({ cmd: 'chassis', action, duration_ms: action === 'stop' ? 0 : Number.parseInt(duration, 10) })}><Icon size={20} /><span>{label}</span></button>
}

function ActionButton({ icon: Icon, label, tone = '', onClick }: { icon?: LucideIcon; label: string; tone?: string; onClick: () => void }) {
  return <button className={`action-button ${tone}`} onClick={onClick}>{Icon && <Icon size={15} />}{label}</button>
}

function VolumeControl({ volume, onChange, onCommit }: { volume: number; onChange: (value: number) => void; onCommit: (value: number) => void }) {
  return <div className="volume-control">
    <div><span><Volume2 size={15} /> Âm lượng</span><strong>{volume}%</strong></div>
    <input type="range" min="0" max="100" value={volume} aria-label="Âm lượng"
      onChange={(event) => onChange(Number(event.target.value))}
      onPointerUp={(event) => onCommit(Number(event.currentTarget.value))}
      onKeyUp={(event) => onCommit(Number(event.currentTarget.value))} />
  </div>
}

export default App
