import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { LiveSearchSheet } from './LiveSearchSheet'
import { apiClient } from '../../app/apiClient'
import { SessionProvider } from '../../app/SessionContext'
import type { Session } from '../../app/session'
import { LoaderContext, type Loader } from '../sources'
import type { LiveSearchResponse } from '../../../electron/featureContracts'

function makeSession(): Session {
  return {
    notice: vi.fn(),
  } as unknown as Session
}

function makeLoader(loadResult = true): { loader: Loader; loadInput: ReturnType<typeof vi.fn> } {
  const loadInput = vi.fn(async () => loadResult)
  const loader: Loader = {
    state: {
      official: { busy: false, loggingIn: false, updatingTool: false, problem: null, notes: [], login: null, signedIn: false, staleBuffer: null },
      commentary: { busy: false, loggingIn: false, updatingTool: false, problem: null, notes: [], login: null, signedIn: false, staleBuffer: null },
    },
    restoring: false,
    restoreProblem: null,
    previousSources: {},
    loadInput,
    loadDescriptor: vi.fn(async () => true),
    restorePrevious: vi.fn(async () => true),
    clearProblem: vi.fn(),
    cancelLoad: vi.fn(),
    retry: vi.fn(async () => true),
    login: vi.fn(async () => {}),
    updateToolAndRetry: vi.fn(async () => {}),
    roomName: null,
    connectRoom: vi.fn(),
    disconnectRoom: vi.fn(),
  }
  return { loader, loadInput }
}

const SAMPLE_RESPONSE: LiveSearchResponse = {
  query: 'CS2',
  searchedAt: 1_700_000_000_000,
  items: [
    {
      id: 'douyu:63136',
      platform: 'douyu',
      roomId: '63136',
      displayRoom: '6657',
      url: 'https://www.douyu.com/63136',
      nickname: '玩机器',
      title: 'PGL Major 淘汰赛解说',
      category: 'CS2',
      status: 'live',
      viewerCount: 397000,
      viewerText: '39.7万',
      coverUrl: null,
      avatarUrl: null,
      relevanceRank: 0,
    },
    {
      id: 'huya:825801',
      platform: 'huya',
      roomId: '825801',
      url: 'https://www.huya.com/825801',
      nickname: '完美世界电竞频道一',
      title: '赛前预告',
      category: 'CS2',
      status: 'offline',
      viewerCount: null,
      coverUrl: null,
      avatarUrl: null,
      relevanceRank: 0,
    },
  ],
  platforms: [
    { platform: 'douyu', ok: true, count: 1 },
    { platform: 'huya', ok: true, count: 1 },
    { platform: 'bilibili', ok: true, count: 0 },
    { platform: 'twitch', ok: false, count: 0, error: 'Twitch 搜索需要可用的系统代理', errorCode: 'proxy-required' },
    { platform: 'youtube', ok: true, count: 0 },
  ],
}

describe('LiveSearchSheet', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('submits search explicitly, shows live and offline items by default, and filters by platform and status', async () => {
    const featureSpy = vi.spyOn(apiClient, 'feature').mockImplementation(async (method) => {
      if (method === 'listSavedRooms') return { ok: true, value: [] } as never
      if (method === 'searchLiveRooms') return { ok: true, value: SAMPLE_RESPONSE } as never
      return { ok: true, value: undefined } as never
    })

    const { loader, loadInput } = makeLoader(true)
    const onClose = vi.fn()
    const onOpenExtraStream = vi.fn(async () => true)

    render(
      <SessionProvider session={makeSession()}>
        <LoaderContext.Provider value={loader}>
          <LiveSearchSheet onClose={onClose} onOpenExtraStream={onOpenExtraStream} />
        </LoaderContext.Provider>
      </SessionProvider>,
    )

    const input = screen.getByRole('searchbox', { name: '搜索直播间关键词' })
    fireEvent.change(input, { target: { value: 'CS2' } })
    // Typing alone must NOT trigger upstream search requests.
    expect(featureSpy.mock.calls.filter(([m]) => m === 'searchLiveRooms')).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: '搜索' }))

    await waitFor(() => expect(screen.getByText('玩机器')).toBeInTheDocument())
    expect(screen.getByText('完美世界电竞频道一')).toBeInTheDocument()
    // Non-blocking warning for failed platform appears alongside successful results.
    expect(screen.getByText(/Twitch 搜索需要可用的系统代理/)).toBeInTheDocument()

    // Filter to live-only hides offline room.
    fireEvent.click(screen.getByRole('radio', { name: '直播中 (1)' }))
    expect(screen.getByText('玩机器')).toBeInTheDocument()
    expect(screen.queryByText('完美世界电竞频道一')).not.toBeInTheDocument()

    // Switch back to all statuses, then filter by Huya platform.
    fireEvent.click(screen.getByRole('radio', { name: '全部 (2)' }))
    fireEvent.click(screen.getByRole('tab', { name: /虎牙/ }))
    expect(screen.queryByText('玩机器')).not.toBeInTheDocument()
    expect(screen.getByText('完美世界电竞频道一')).toBeInTheDocument()

    // Switch back to all and load into 画面.
    fireEvent.click(screen.getByRole('tab', { name: /全部/ }))
    const cards = screen.getAllByRole('listitem')
    fireEvent.click(within(cards[0]!).getByRole('button', { name: '载入画面' }))
    await waitFor(() => expect(loadInput).toHaveBeenCalledWith('official', 'https://www.douyu.com/63136'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('locks primary action when opened from 解说 and allows switching to free selection', async () => {
    vi.spyOn(apiClient, 'feature').mockImplementation(async (method) => {
      if (method === 'listSavedRooms') return { ok: true, value: [] } as never
      if (method === 'searchLiveRooms') return { ok: true, value: SAMPLE_RESPONSE } as never
      return { ok: true, value: undefined } as never
    })

    const { loader, loadInput } = makeLoader(true)
    const onClose = vi.fn()

    render(
      <SessionProvider session={makeSession()}>
        <LoaderContext.Provider value={loader}>
          <LiveSearchSheet targetRole="commentary" onClose={onClose} />
        </LoaderContext.Provider>
      </SessionProvider>,
    )

    expect(screen.getByText('当前目标：载入到「解说」')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索直播间关键词' }), { target: { value: 'CS2' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))

    await waitFor(() => expect(screen.getByText('玩机器')).toBeInTheDocument())
    const firstCard = screen.getAllByRole('listitem')[0]!
    expect(within(firstCard).getByRole('button', { name: '载入解说' })).toBeInTheDocument()
    expect(within(firstCard).queryByRole('button', { name: '载入画面' })).not.toBeInTheDocument()

    // Unlock to free selection shows both 载入画面 and 载入解说.
    fireEvent.click(screen.getByRole('button', { name: '切换为自由选择' }))
    expect(within(firstCard).getByRole('button', { name: '载入画面' })).toBeInTheDocument()
    expect(within(firstCard).getByRole('button', { name: '载入解说' })).toBeInTheDocument()

    fireEvent.click(within(firstCard).getByRole('button', { name: '载入解说' }))
    await waitFor(() => expect(loadInput).toHaveBeenCalledWith('commentary', 'https://www.douyu.com/63136'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('locks primary action to 同屏观看 when opened from extra streams popover', async () => {
    vi.spyOn(apiClient, 'feature').mockImplementation(async (method) => {
      if (method === 'listSavedRooms') return { ok: true, value: [] } as never
      if (method === 'searchLiveRooms') return { ok: true, value: SAMPLE_RESPONSE } as never
      return { ok: true, value: undefined } as never
    })

    const { loader } = makeLoader(true)
    const onClose = vi.fn()
    const onOpenExtraStream = vi.fn(async () => true)

    render(
      <SessionProvider session={makeSession()}>
        <LoaderContext.Provider value={loader}>
          <LiveSearchSheet targetRole="extra" onClose={onClose} onOpenExtraStream={onOpenExtraStream} />
        </LoaderContext.Provider>
      </SessionProvider>,
    )

    expect(screen.getByText('当前目标：添加到「同屏观看」')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索直播间关键词' }), { target: { value: 'CS2' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))

    await waitFor(() => expect(screen.getByText('玩机器')).toBeInTheDocument())
    const firstCard = screen.getAllByRole('listitem')[0]!
    fireEvent.click(within(firstCard).getByRole('button', { name: '同屏观看' }))
    await waitFor(() => expect(onOpenExtraStream).toHaveBeenCalledWith(SAMPLE_RESPONSE.items[0]))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('supports retrying failed platforms, incremental platform fetch, and toggling favorites', async () => {
    let savedList: Array<{ id: string; role: 'official' | 'commentary'; input: string; platform: string; label: string; savedAt: number }> = []
    const featureSpy = vi.spyOn(apiClient, 'feature').mockImplementation(async (method, args) => {
      if (method === 'listSavedRooms') return { ok: true, value: savedList } as never
      if (method === 'saveRoom') {
        const input = args as { role: 'official' | 'commentary'; input: string; platform: string; label: string }
        const created = { id: 'saved-1', ...input, savedAt: Date.now() }
        savedList = [created]
        return { ok: true, value: created } as never
      }
      if (method === 'removeSavedRoom') {
        savedList = []
        return { ok: true, value: { removed: true } } as never
      }
      if (method === 'searchLiveRooms') {
        const req = args as { query: string; platforms?: string[]; refresh?: boolean }
        if (req.refresh && req.platforms?.length === 1 && req.platforms[0] === 'twitch') {
          return {
            ok: true,
            value: {
              query: req.query,
              searchedAt: 1_700_000_005_000,
              items: [{
                id: 'twitch:eslcs',
                platform: 'twitch',
                roomId: 'eslcs',
                displayRoom: 'eslcs',
                url: 'https://www.twitch.tv/eslcs',
                nickname: 'ESLCS',
                title: 'IEM Live',
                status: 'live',
                viewerCount: 42000,
                coverUrl: null,
                avatarUrl: null,
                relevanceRank: 0,
              }],
              platforms: [{ platform: 'twitch', ok: true, count: 1 }],
            },
          } as never
        }
        return { ok: true, value: SAMPLE_RESPONSE } as never
      }
      return { ok: true, value: undefined } as never
    })

    const { loader } = makeLoader(true)
    render(
      <SessionProvider session={makeSession()}>
        <LoaderContext.Provider value={loader}>
          <LiveSearchSheet onClose={vi.fn()} />
        </LoaderContext.Provider>
      </SessionProvider>,
    )

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索直播间关键词' }), { target: { value: 'CS2' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    await waitFor(() => expect(screen.getByText('玩机器')).toBeInTheDocument())

    // Retry failed Twitch platform merges new Twitch result while preserving Douyu/Huya.
    fireEvent.click(screen.getByRole('button', { name: '重试受限平台' }))
    await waitFor(() => expect(screen.getByText('ESLCS')).toBeInTheDocument())
    expect(screen.getByText('玩机器')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试受限平台' })).not.toBeInTheDocument()

    // Save to favorites and then unsave.
    const starBtn = screen.getByRole('button', { name: '收藏 玩机器' })
    fireEvent.click(starBtn)
    await waitFor(() => expect(screen.getByRole('button', { name: '取消收藏 玩机器' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '取消收藏 玩机器' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '收藏 玩机器' })).toBeInTheDocument())

    expect(featureSpy).toHaveBeenCalledWith('saveRoom', expect.objectContaining({
      platform: 'douyu',
      input: 'https://www.douyu.com/63136',
      label: '玩机器',
    }))
  })

  it('preserves in-flight single-platform results when switching to 全部 mid-flight', async () => {
    let resolveDouyu!: (value: { ok: true; value: LiveSearchResponse }) => void
    let resolveRest!: (value: { ok: true; value: LiveSearchResponse }) => void
    vi.spyOn(apiClient, 'feature').mockImplementation((method, args) => {
      if (method === 'listSavedRooms') return Promise.resolve({ ok: true, value: [] }) as never
      if (method === 'searchLiveRooms') {
        const req = args as { platforms?: string[] }
        if (req.platforms?.length === 1 && req.platforms[0] === 'douyu') {
          return new Promise(resolve => { resolveDouyu = resolve }) as never
        }
        return new Promise(resolve => { resolveRest = resolve }) as never
      }
      return Promise.resolve({ ok: true, value: undefined }) as never
    })

    const { loader } = makeLoader(true)
    render(
      <SessionProvider session={makeSession()}>
        <LoaderContext.Provider value={loader}>
          <LiveSearchSheet onClose={vi.fn()} />
        </LoaderContext.Provider>
      </SessionProvider>,
    )

    // Pick Douyu first and submit.
    fireEvent.click(screen.getByRole('tab', { name: '斗鱼' }))
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索直播间关键词' }), { target: { value: 'CS2' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))

    // Before Douyu returns, switch to 全部 to trigger the remaining 4 platforms.
    fireEvent.click(screen.getByRole('tab', { name: /全部/ }))

    // Resolve the remaining 4 platforms first, then Douyu settles afterwards.
    resolveRest({
      ok: true,
      value: {
        query: 'CS2',
        searchedAt: 2,
        items: [SAMPLE_RESPONSE.items[1]!],
        platforms: [
          { platform: 'huya', ok: true, count: 1 },
          { platform: 'bilibili', ok: true, count: 0 },
          { platform: 'twitch', ok: true, count: 0 },
          { platform: 'youtube', ok: true, count: 0 },
        ],
      },
    })
    await waitFor(() => expect(screen.getByText('完美世界电竞频道一')).toBeInTheDocument())

    resolveDouyu({
      ok: true,
      value: {
        query: 'CS2',
        searchedAt: 3,
        items: [SAMPLE_RESPONSE.items[0]!],
        platforms: [{ platform: 'douyu', ok: true, count: 1 }],
      },
    })
    await waitFor(() => expect(screen.getByText('玩机器')).toBeInTheDocument())
    expect(screen.getByText('完美世界电竞频道一')).toBeInTheDocument()
  })

  it('prevents duplicate extra-stream submission for the same card while another card is also in flight', async () => {
    vi.spyOn(apiClient, 'feature').mockImplementation(async (method) => {
      if (method === 'listSavedRooms') return { ok: true, value: [] } as never
      if (method === 'searchLiveRooms') return { ok: true, value: SAMPLE_RESPONSE } as never
      return { ok: true, value: undefined } as never
    })

    const submitted: string[] = []
    const resolvers: Array<(ok: boolean) => void> = []
    const onOpenExtraStream = vi.fn((item) => {
      submitted.push(item.id)
      return new Promise<boolean>(resolve => { resolvers.push(resolve) })
    })

    const { loader } = makeLoader(true)
    render(
      <SessionProvider session={makeSession()}>
        <LoaderContext.Provider value={loader}>
          <LiveSearchSheet targetRole="extra" onClose={vi.fn()} onOpenExtraStream={onOpenExtraStream} />
        </LoaderContext.Provider>
      </SessionProvider>,
    )

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索直播间关键词' }), { target: { value: 'CS2' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    await waitFor(() => expect(screen.getByText('玩机器')).toBeInTheDocument())

    const [cardA, cardB] = screen.getAllByRole('listitem')
    const btnA = within(cardA!).getByRole('button', { name: '同屏观看' })
    const btnB = within(cardB!).getByRole('button', { name: '同屏观看' })

    fireEvent.click(btnA)
    fireEvent.click(btnB)
    // Card A must stay disabled even after Card B starts opening.
    expect(btnA).toBeDisabled()
    expect(btnB).toBeDisabled()
    fireEvent.click(btnA)
    expect(submitted).toEqual(['douyu:63136', 'huya:825801'])

    resolvers.forEach(resolve => resolve(false))
    await waitFor(() => expect(btnA).not.toBeDisabled())
  })
})

describe('Android live search', () => {
  beforeEach(() => { document.documentElement.dataset.fy1Android = 'true' })
  afterEach(() => { delete document.documentElement.dataset.fy1Android })

  it('shows domestic results without waiting for the foreign route; hides desktop-only streams', async () => {
    let finish!: () => void
    const foreign = new Promise<void>(resolve => { finish = resolve })
    const feature = vi.spyOn(apiClient, 'feature').mockImplementation(async (method, args) => {
      if (method !== 'searchLiveRooms') return { ok: true, value: [] } as never
      const { platforms } = args as { platforms: string[] }
      if (platforms.includes('youtube')) await foreign
      return { ok: true, value: {
        ...SAMPLE_RESPONSE,
        platforms: SAMPLE_RESPONSE.platforms.filter(item => platforms.includes(item.platform)),
        items: SAMPLE_RESPONSE.items.filter(item => platforms.includes(item.platform)),
      } } as never
    })
    const { loader } = makeLoader()
    render(<SessionProvider session={makeSession()}><LoaderContext.Provider value={loader}>
      <LiveSearchSheet onClose={vi.fn()} onOpenExtraStream={vi.fn()} />
    </LoaderContext.Provider></SessionProvider>)
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'CS2' } })
    fireEvent.submit(input.closest('form')!)
    await screen.findByText('玩机器')
    expect(input).not.toHaveFocus()
    expect(screen.queryByRole('button', { name: '同屏' })).not.toBeInTheDocument()
    expect(feature.mock.calls.filter(([m]) => m === 'searchLiveRooms')).toHaveLength(3)
    finish()
    await screen.findByRole('button', { name: '重试受限平台' })
    expect(screen.getByText('玩机器')).toBeInTheDocument()
  })

  it('does not confuse a service failure with no matching anchor', async () => {
    vi.spyOn(apiClient, 'feature').mockImplementation(async method => method === 'searchLiveRooms'
      ? { ok: false, code: 'not-available', message: '搜索不可用' } as never
      : { ok: true, value: [] } as never)
    const { loader } = makeLoader()
    render(<SessionProvider session={makeSession()}><LoaderContext.Provider value={loader}>
      <LiveSearchSheet onClose={vi.fn()} />
    </LoaderContext.Provider></SessionProvider>)
    fireEvent.click(screen.getByRole('tab', { name: '斗鱼' }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '测试' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    await screen.findByRole('alert')
    expect(screen.queryByText(/未找到与/)).not.toBeInTheDocument()
  })
})

describe('Android 抖音入口', () => {
  beforeEach(() => {
    document.documentElement.dataset.fy1Android = 'true'
    window.localStorage.clear()
  })
  afterEach(() => {
    delete document.documentElement.dataset.fy1Android
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  function show() {
    const feature = vi.spyOn(apiClient, 'feature').mockImplementation(async () => ({ ok: true, value: [] } as never))
    const { loader, loadInput } = makeLoader()
    render(<SessionProvider session={makeSession()}><LoaderContext.Provider value={loader}>
      <LiveSearchSheet onClose={vi.fn()} />
    </LoaderContext.Provider></SessionProvider>)
    return { loadInput, feature, field: screen.getByRole('searchbox') }
  }

  const room = {
    id: 'douyin:online:123', platform: 'douyin', roomId: '123', nickname: '赛事主播',
    title: '赛事直播', viewerText: '1.2万', url: 'https://live.douyin.com/123',
    coverUrl: '/search-image/' + 'a'.repeat(32), avatarUrl: '/search-image/' + 'b'.repeat(32),
  }

  it('uses the shared search form and preview, with no additional search or website link', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, value: { scope: '游戏', items: [room] } })
    vi.stubGlobal('streamSyncer', { invoke })
    const { field, loadInput } = show()
    fireEvent.click(screen.getByRole('tab', { name: '抖音' }))
    expect(field).toHaveAttribute('placeholder', '主播、房间或赛事')
    expect(screen.getByText('搜主播、房号或赛事。')).toBeInTheDocument()
    fireEvent.change(field, { target: { value: '赛事主播' } })
    expect(invoke).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    const card = await screen.findByRole('listitem')
    expect(invoke).toHaveBeenCalledWith('searchAndroidDouyin', { query: '赛事主播', refresh: false })
    expect(card).toHaveClass('search-card', 'is-live')
    expect(card.querySelector('.search-cover')).toHaveAttribute('src', room.coverUrl)
    expect(within(card).getByText('1.2万')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByText(/搜用户|搜公开分区|搜直播|本机收藏与历史/)).not.toBeInTheDocument()
    fireEvent.error(card.querySelector('.search-cover')!)
    expect(card.querySelector('.search-fallback-avatar')).toHaveAttribute('src', room.avatarUrl)
    fireEvent.click(screen.getByRole('radio', { name: '未开播' }))
    expect(screen.getByText(/暂时无法查询未开播的主播/)).toBeInTheDocument()
    expect(screen.queryByRole('listitem')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '直播中 (1)' }))
    fireEvent.click(screen.getByRole('button', { name: '载入画面' }))
    await waitFor(() => expect(loadInput).toHaveBeenCalledWith('official', room.url))
  })

  it('merges all platforms once and reuses the same results on platform switches', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, value: { scope: '游戏', items: [room] } })
    vi.stubGlobal('streamSyncer', { invoke })
    const { field, feature } = show()
    feature.mockImplementation(async method => method === 'searchLiveRooms'
      ? { ok: true, value: SAMPLE_RESPONSE } as never : { ok: true, value: [] } as never)
    fireEvent.change(field, { target: { value: '赛事' } })
    fireEvent.submit(field.closest('form')!)
    await screen.findByRole('radio', { name: '全部 (3)' })
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    fireEvent.click(screen.getByRole('tab', { name: /抖音/ }))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText(room.nickname)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /斗鱼/ }))
    expect(screen.queryByText(room.nickname)).toBeNull()
    expect(screen.getByText('玩机器')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /全部/ }))
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('discards superseded results and keeps failure, retry and empty states separate', async () => {
    let finish!: (value: unknown) => void
    const invoke = vi.fn().mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, value: { scope: '游戏', items: [] } })
    vi.stubGlobal('streamSyncer', { invoke })
    const { field } = show()
    fireEvent.click(screen.getByRole('tab', { name: '抖音' }))
    fireEvent.change(field, { target: { value: '旧搜索' } })
    fireEvent.submit(field.closest('form')!)
    fireEvent.change(field, { target: { value: '新搜索' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    await screen.findByText(/暂时无法读取公开直播/)
    expect(screen.queryByText(/没有匹配项/)).toBeNull()
    finish({ ok: true, value: { scope: '游戏', items: [room] } })
    fireEvent.click(screen.getByRole('button', { name: '重试受限平台' }))
    await screen.findByText(/公开直播中没有匹配项/)
    expect(invoke).toHaveBeenLastCalledWith('searchAndroidDouyin', { query: '新搜索', refresh: true })
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(screen.queryByText(/暂时无法读取公开直播/)).toBeNull()
  })

  it('supports direct room numbers and both roles in the shared search sheet', async () => {
    const { field, loadInput, feature } = show()
    fireEvent.click(screen.getByRole('tab', { name: '抖音' }))
    fireEvent.change(field, { target: { value: '123456' } })
    fireEvent.submit(field.closest('form')!)
    await screen.findByText('待载入 · 房号 123456')
    expect(screen.getByRole('button', { name: '载入画面' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '载入解说' }))
    await waitFor(() => expect(loadInput).toHaveBeenCalledWith('commentary', 'https://live.douyin.com/123456'))
    expect(feature.mock.calls.some(([method]) => method === 'searchLiveRooms')).toBe(false)
  })

  it('intercepts long share captions from All before truncation without exposing them to remote search', async () => {
    const { field, loadInput, feature } = show()
    fireEvent.paste(field, { clipboardData: { getData: () => '分享的直播间'.repeat(25) + '\nhttps://v.douyin.com/Ac1/?from=copy\n复制链接打开抖音' } })
    expect(screen.getByRole('tab', { name: '抖音' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('button', { name: '载入画面' }))
    await waitFor(() => expect(loadInput).toHaveBeenCalledWith('official', 'https://v.douyin.com/Ac1/'))
    expect(feature.mock.calls.some(([method]) => method === 'searchLiveRooms')).toBe(false)
  })

  it('rejects a wrapped URL instead of joining its two room-number fragments', async () => {
    const { field, feature } = show()
    fireEvent.paste(field, { clipboardData: { getData: () => 'https://live.douyin.com/123\n45' } })
    await screen.findByText(/请检查抖音直播房号/)
    expect(screen.queryByRole('button', { name: '载入画面' })).toBeNull()
    expect(feature.mock.calls.some(([method]) => method === 'searchLiveRooms')).toBe(false)
  })
})
