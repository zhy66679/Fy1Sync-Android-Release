import { describe, expect, it } from 'vitest'
import { stepsForTour } from './onboardingSteps'

describe('Android onboarding hierarchy', () => {
  it('offers two actionable ways in and three tips for an actual player', () => {
    const intake = stepsForTour('intake', 'auto-stage1', true)
    expect(intake.map(step => step.id)).toEqual(['android-source', 'android-discovery'])
    expect(intake.at(-1)?.nextLabel).toBe('去添加')
    expect(intake[0]!.targets).toContain('[data-tour="intake-field"]')
    expect(intake[1]!.targets).toContain('.intake-actions .intake-find')
    expect(intake[1]!.targets).not.toContain('[data-tour="intake-schedule"]')
    expect(intake[0]!.title).toMatch(/直播.*解说/)
    expect(intake[1]!.targets[0]).toBe('.intake-history')
    for (const term of ['Android 8.0', 'ARM64', '手机', '平板', '导入', '载入', '开始观看', '×', '只退出那一路', '预览', '历史记录', '搜索直播间', '收藏夹']) {
      expect(intake.map(step => step.body).join(' ')).toContain(term)
    }
    const player = stepsForTour('player', 'auto-stage2', true)
    expect(player.map(step => step.id)).toEqual(['android-transport', 'android-pair', 'android-options'])
    expect(player.at(-1)?.targets).toEqual(['[data-tour="mobile-more"]'])
    expect(player.at(-1)?.body).toContain('更多 → 设置')
    expect(player.at(-1)?.body).not.toContain('底栏')
    expect(player.at(-1)?.nextLabel).toBe('完成引导')
    for (const term of ['轻点', '追新', '返回', '声音按钮', '自动对齐', '播放', '外观', '网络', '工具', '换机备份', '清理存储', '返回一次', '打开面板前']) {
      expect(player.map(step => step.body).join(' ')).toContain(term)
    }
    for (const step of [...intake, ...player]) {
      expect(step.interactive).toBe(true)
      expect(step.trigger).toBeUndefined()
      expect(step.body).not.toMatch(/导入浏览器|Cookie|独立窗口|鼠标|快捷键|赛程|好友同步/)
    }
  })

  it('keeps five manual tips independent of the original desktop tutorial', () => {
    const mobile = (['intake', 'player'] as const).flatMap(stage => stepsForTour(stage, 'continuous', true))
    expect(mobile).toHaveLength(5)
    expect(mobile.slice(0, -1).every(step => step.nextLabel === undefined)).toBe(true)
    expect(mobile.at(-1)?.nextLabel).toBe('完成引导')
    expect(stepsForTour('intake', 'auto-stage1', false).map(step => step.id)).toContain('open-schedule')
    expect(stepsForTour('intake', 'continuous', false).at(-1)?.nextLabel).toBe('看播放控制栏')
  })
})
