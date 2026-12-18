import { resolveAssetUrl } from '../../config/vmProfiles'
import type {
  CourseGroup,
  LoadedScenario,
  RawScenarioIndex,
  ScenarioStep,
  ScenarioSummary,
  StepCheckSpec,
} from './types'

const SAFE_SCENARIO_ID_RE = /^[a-zA-Z0-9_-]+$/
const SAFE_RELATIVE_ASSET_RE = /^[a-zA-Z0-9_./-]+$/

function assertSafeScenarioId(scenarioId: string): void {
  if (!SAFE_SCENARIO_ID_RE.test(scenarioId)) {
    throw new Error(`非法关卡标识：${scenarioId}`)
  }
}

function assertSafeRelativeAssetPath(assetPath: string): void {
  if (
    !assetPath ||
    assetPath.startsWith('/') ||
    assetPath.includes('..') ||
    !SAFE_RELATIVE_ASSET_RE.test(assetPath)
  ) {
    throw new Error(`非法关卡资源路径：${assetPath}`)
  }
}

export class CourseRepository {
  private coursesPromise: Promise<CourseGroup[]> | null = null
  private coursesCache: CourseGroup[] | null = null
  private scenarioCache = new Map<string, LoadedScenario>()
  private markdownCache = new Map<string, string>()
  private scriptCache = new Map<string, string>()

  async getCourses(): Promise<CourseGroup[]> {
    if (this.coursesCache) return this.coursesCache
    if (this.coursesPromise) return this.coursesPromise

    const url = resolveAssetUrl('courses/courses_db.json')
    this.coursesPromise = fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error(`课程索引加载失败（HTTP ${res.status}）`)
        const data = (await res.json()) as CourseGroup[]
        this.coursesCache = data
        return data
      })
      .catch((err) => {
        this.coursesPromise = null
        throw err
      })

    return this.coursesPromise
  }

  async findCourse(courseId: string): Promise<CourseGroup | undefined> {
    const courses = await this.getCourses()
    return courses.find((c) => c.id === courseId)
  }

  async findScenarioMeta(
    courseId: string,
    scenarioId: string,
  ): Promise<{ course: CourseGroup; scenario: ScenarioSummary; orderIndex: number } | undefined> {
    const courses = await this.getCourses()
    const course = courses.find((c) => c.id === courseId)
    if (course) {
      const idx = course.scenarios.findIndex((s) => s.id === scenarioId)
      if (idx >= 0) {
        return { course, scenario: course.scenarios[idx], orderIndex: idx }
      }
    }
    // 兜底：若 courseId 变化（如课程重构后旧收藏链接），按 scenarioId 跨课程定位
    for (const c of courses) {
      const idx = c.scenarios.findIndex((s) => s.id === scenarioId)
      if (idx >= 0) {
        return { course: c, scenario: c.scenarios[idx], orderIndex: idx }
      }
    }
    return undefined
  }

  private assertNotHtmlResponse(res: Response, relativePath: string): void {
    const contentType = res.headers?.get?.('content-type')?.toLowerCase() ?? ''
    if (contentType.includes('text/html')) {
      throw new Error(`资源返回了异常 HTML 页面（${relativePath}）`)
    }
  }

  private async fetchTextAsset(relativePath: string): Promise<string> {
    const cached = this.scriptCache.get(relativePath)
    if (cached !== undefined) {
      return cached
    }
    const res = await fetch(resolveAssetUrl(relativePath))
    if (!res.ok) {
      throw new Error(`加载关卡脚本失败（${relativePath}，HTTP ${res.status}）`)
    }
    this.assertNotHtmlResponse(res, relativePath)
    const text = await res.text()
    this.scriptCache.set(relativePath, text)
    return text
  }

  async getScenario(scenarioId: string): Promise<LoadedScenario> {
    assertSafeScenarioId(scenarioId)
    const cached = this.scenarioCache.get(scenarioId)
    if (cached) return cached

    const base = `courses/${scenarioId}`
    const res = await fetch(resolveAssetUrl(`${base}/index.json`))
    if (!res.ok) {
      throw new Error(`加载关卡配置失败（${scenarioId}，HTTP ${res.status}）`)
    }
    this.assertNotHtmlResponse(res, `${base}/index.json`)
    const raw = (await res.json()) as RawScenarioIndex
    const details = raw.details ?? {}

    // 解析初始化脚本（支持 inline setup、setupScript 或 intro.background 外部脚本）
    let setupScript: string | undefined = details.setup?.trim() || undefined
    const setupPath = details.setupScript || details.intro?.background
    if (!setupScript && setupPath) {
      assertSafeRelativeAssetPath(setupPath)
      const loaded = await this.fetchTextAsset(`${base}/${setupPath}`)
      if (loaded.trim()) setupScript = loaded.trim()
    }

    const steps: ScenarioStep[] = []
    if (details.intro?.text) {
      steps.push({
        index: steps.length,
        title: details.intro.title || '导读与环境准备',
        textPath: details.intro.text,
      })
    }

    if (Array.isArray(details.steps)) {
      for (const s of details.steps) {
        let check: StepCheckSpec | undefined = s.check
        if (!check && s.verify) {
          check = {
            description: '完成本步实操任务并通过脚本验证',
            verifyScript: s.verify,
          }
        }
        steps.push({
          index: steps.length,
          title: s.title || `步骤 ${steps.length + 1}`,
          textPath: s.text,
          check,
        })
      }
    }

    if (details.finish?.text) {
      steps.push({
        index: steps.length,
        title: details.finish.title || '总结与延伸',
        textPath: details.finish.text,
      })
    }

    const loaded: LoadedScenario = {
      id: scenarioId,
      title: raw.title || scenarioId,
      description: raw.description || '',
      setupScript,
      steps,
    }

    this.scenarioCache.set(scenarioId, loaded)
    return loaded
  }

  async getStepMarkdown(scenarioId: string, textPath: string): Promise<string> {
    assertSafeScenarioId(scenarioId)
    assertSafeRelativeAssetPath(textPath)
    const key = `${scenarioId}/${textPath}`
    const cached = this.markdownCache.get(key)
    if (cached !== undefined) return cached

    const res = await fetch(resolveAssetUrl(`courses/${key}`))
    if (!res.ok) {
      throw new Error(`加载步骤内容失败（${textPath}，HTTP ${res.status}）`)
    }
    this.assertNotHtmlResponse(res, `courses/${key}`)
    const content = await res.text()
    this.markdownCache.set(key, content)
    return content
  }

  async getVerifyScript(scenarioId: string, scriptPath: string): Promise<string> {
    assertSafeScenarioId(scenarioId)
    assertSafeRelativeAssetPath(scriptPath)
    return this.fetchTextAsset(`courses/${scenarioId}/${scriptPath}`)
  }

  clearCache(): void {
    this.coursesPromise = null
    this.coursesCache = null
    this.scenarioCache.clear()
    this.markdownCache.clear()
    this.scriptCache.clear()
  }
}

export const courseRepository = new CourseRepository()
