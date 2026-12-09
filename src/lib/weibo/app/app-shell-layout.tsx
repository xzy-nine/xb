import { cn } from 'cn'
import { Maximize2, Minimize2, Sparkles, Zap } from 'lucide-react'
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion } from 'motion/react'
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react'
import type { ReactNode } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useLocation } from 'react-router'

import { getUiPortalContainer } from '@/components/ui/portal'
import type { AppTheme } from '@/lib/app-settings'
import { useAppSettings } from '@/lib/app-settings-store'
import type { CustomContentWidth } from '@/lib/app-settings.custom'
import { getCachedImageUrl } from '@/lib/image-cache.custom'
import type { AppShellContextValue } from '@/lib/weibo/app/app-shell-context'
import { resolveColumnWidthPx } from '@/lib/weibo/app/column-width'
import { getContentWidthAdjustedMaxWidth } from '@/lib/weibo/app/content-width'
import { ImmersiveHeaderHiddenContext } from '@/lib/weibo/app/immersive-header'
import {
  type MainScrollRoot,
  readMainScrollRoot,
  setMainScrollRootNode,
} from '@/lib/weibo/app/main-scroll-root'
import { BackToTop } from '@/lib/weibo/components/back-to-top'
import { ImmersiveExitRail, NavigationRail } from '@/lib/weibo/components/navigation-rail'
import { RightRail } from '@/lib/weibo/components/right-rail'
import {
  PAGE_KINDS_WITH_SCROLL_RESTORATION,
  type WeiboPageDescriptor,
} from '@/lib/weibo/route/page-descriptor'
import { parseWeiboUrl } from '@/lib/weibo/route/parse-weibo-url'
import { forwardBlankAreaWheelToMainColumn } from '@/lib/weibo/workspace/blank-area-wheel'
import { SortableColumnCanvas } from '@/lib/weibo/workspace/sortable-column-canvas'
import type { AuxiliaryColumn } from '@/lib/weibo/workspace/workspace-store'

export { useAppShellContext } from '@/lib/weibo/app/app-shell-context'

/** Routes whose primary feed scrolls inside ShellFrame `<main>` (timeline + profile posts). */
function readDocumentScrollTop(): number {
  return (
    window.scrollY ||
    document.scrollingElement?.scrollTop ||
    document.documentElement.scrollTop ||
    0
  )
}

function writeDocumentScrollTop(top: number) {
  const nextTop = Math.max(0, top)
  if (readDocumentScrollTop() === nextTop) return
  window.scrollTo?.({ top: nextTop, behavior: 'instant' })
  if (document.scrollingElement) {
    document.scrollingElement.scrollTop = nextTop
  } else {
    document.documentElement.scrollTop = nextTop
  }
}

function readDocumentScrollHeight(): number {
  return document.scrollingElement?.scrollHeight ?? document.documentElement.scrollHeight
}

function mainScrollRestorationKey(pathname: string, search: string): string | null {
  const page = parseWeiboUrl(new URL(`${pathname}${search}`, window.location.origin).href)
  if (PAGE_KINDS_WITH_SCROLL_RESTORATION.has(page.kind)) {
    return `${pathname}${search}`
  }
  return null
}

export function getContentColumnOffset(previousLeft: number, nextLeft: number): number | null {
  const offset = previousLeft - nextLeft
  return Number.isFinite(offset) && Math.abs(offset) >= 1 ? offset : null
}

export function scheduleContentColumnAnimation(
  onCenter: FrameRequestCallback,
  requestFrame: (callback: FrameRequestCallback) => number = window.requestAnimationFrame,
) {
  return requestFrame(() => {
    requestFrame(onCenter)
  })
}

interface ContentColumnMotionValue {
  get: () => number
  set: (value: number) => void
}

type ContentColumnAnimate = (
  motionX: ContentColumnMotionValue,
  target: number,
  transition: { duration: number; ease?: readonly [number, number, number, number] },
) => { stop: () => void }

export function startContentColumnTransition({
  motionX,
  offset,
  transition,
  animateTo = (value, target, options) => {
    const playback = animate(value as never, target, options)
    return { stop: () => playback.stop() }
  },
  requestFrame = window.requestAnimationFrame,
}: {
  motionX: ContentColumnMotionValue
  offset: number
  transition: { duration: number; ease?: readonly [number, number, number, number] }
  animateTo?: ContentColumnAnimate
  requestFrame?: (callback: FrameRequestCallback) => number
}) {
  motionX.set(offset)
  return scheduleContentColumnAnimation(() => {
    animateTo(motionX, 0, transition)
  }, requestFrame)
}

const immersiveChromeTransition = {
  duration: 0.18,
  ease: [0.23, 1, 0.32, 1] as const,
}

const immersiveColumnTransition = {
  duration: 0.28,
  ease: [0.23, 1, 0.32, 1] as const,
}

const reducedMotionChromeTransition = { duration: 0.12 }

const immersiveChromeStyle = { willChange: 'transform, opacity' }

const contentWidthClass: Record<CustomContentWidth, string> = {
  narrower: 'lg:max-w-[800px] xl:max-w-[1000px]',
  narrow: 'lg:max-w-[950px] xl:max-w-[1150px]',
  standard: 'lg:max-w-[1100px] xl:max-w-[1300px]',
  wide: 'lg:max-w-[1250px] xl:max-w-[1450px]',
  wider: 'lg:max-w-[1400px] xl:max-w-[1600px]',
  custom: 'lg:max-w-[var(--xb-content-width)]',
}

interface ShellFrameProps {
  pageKind: WeiboPageDescriptor['kind']
  viewingProfileUserId?: string | null
  rewriteEnabled: boolean
  theme: AppTheme
  contentWidth: CustomContentWidth
  customContentWidth: number
  /** 多列工作区开关；关闭时按单栏布局渲染。 */
  multiColumnEnabled: boolean
  onRewriteEnabledChange: (enabled: boolean) => void
  onThemeChange: (theme: AppTheme) => void
  onSettingsOpen: () => void
  onComposeOpen: () => void
  onSidebarCollapsedChange?: (collapsed: boolean) => void
  auxiliaryColumns?: AuxiliaryColumn[]
  onColumnPickerOpen?: () => void
  onRemoveAuxiliaryColumn?: (columnId: string) => void
  onMoveAuxiliaryColumn?: (columnId: string, targetIndex: number) => Promise<void>
  onWidthAuxiliaryColumn?: (columnId: string, width: number) => Promise<void>
  onMainWidthChange?: (width: number) => Promise<void>
  onFocusAuxiliaryColumn?: (columnId: string | null) => void
  focusedColumnId?: string | null
  canvasScrollLeft?: number
  onCanvasScrollLeftChange?: (scrollLeft: number) => void
  mainRef: MainScrollRoot
  appShellContext: AppShellContextValue
  children: ReactNode
}

export function ShellFrame({
  pageKind,
  viewingProfileUserId,
  rewriteEnabled,
  theme,
  contentWidth,
  customContentWidth,
  multiColumnEnabled,
  onRewriteEnabledChange,
  onThemeChange,
  onSettingsOpen,
  onComposeOpen,
  onSidebarCollapsedChange,
  auxiliaryColumns = [],
  onColumnPickerOpen,
  onRemoveAuxiliaryColumn,
  onMoveAuxiliaryColumn,
  onWidthAuxiliaryColumn,
  onMainWidthChange,
  onFocusAuxiliaryColumn,
  focusedColumnId,
  canvasScrollLeft,
  onCanvasScrollLeftChange,
  mainRef,
  appShellContext,
  children,
}: ShellFrameProps) {
  const location = useLocation()
  const savedMainScrollByRouteRef = useRef<Partial<Record<string, number>>>({})
  const savedScrollAnchorByRouteRef = useRef<Partial<Record<string, string>>>({})
  const locationRef = useRef(location)
  useLayoutEffect(() => {
    locationRef.current = location
  }, [location])
  const showRightRail = useAppSettings((state) => state.navigation.showRightRail)
  const immersiveMode = useAppSettings((state) => state.navigation.immersiveMode)
  const updateSettings = useAppSettings((state) => state.updateSettings)
  const shouldReduceMotion = useReducedMotion()
  const contentColumnX = useMotionValue(0)
  const columnWidthPx = useAppSettings((state) =>
    resolveColumnWidthPx(state.navigation.columnWidth, state.navigation.customColumnWidth),
  )
  const shellLayout = useAppSettings((state) => state.navigation.shellLayout)
  const useDocumentScroll = multiColumnEnabled && auxiliaryColumns.length === 0
  const navigationRail = (
    <NavigationRail
      pageKind={pageKind}
      viewingProfileUserId={viewingProfileUserId}
      rewriteEnabled={rewriteEnabled}
      theme={theme}
      onRewriteEnabledChange={onRewriteEnabledChange}
      onThemeChange={onThemeChange}
      onSettingsOpen={onSettingsOpen}
      onComposeOpen={onComposeOpen}
      onColumnPickerOpen={onColumnPickerOpen}
      onPrimaryNavigate={() => onFocusAuxiliaryColumn?.(null)}
      onSidebarCollapsedChange={onSidebarCollapsedChange ?? (() => undefined)}
    />
  )

  const [mainScrollRoot, setMainScrollRoot] = useState<HTMLDivElement | null>(null)
  const [immersiveHeaderState, setImmersiveHeaderState] = useState({
    immersive: immersiveMode,
    hidden: false,
  })
  const areImmersiveHeadersHidden =
    immersiveHeaderState.immersive === immersiveMode && immersiveHeaderState.hidden
  const setAreImmersiveHeadersHidden = useCallback(
    (hidden: boolean) => {
      setImmersiveHeaderState({ immersive: immersiveMode, hidden })
    },
    [immersiveMode],
  )
  const [immersiveColumnWidth, setImmersiveColumnWidth] = useState<number | null>(null)
  const contentMainRef = useRef<HTMLElement | null>(null)
  const workspaceRef = useRef<HTMLDivElement | null>(null)
  const contentColumnPreviousLeftRef = useRef<number | null>(null)
  const contentColumnFrameRef = useRef<number | null>(null)
  const contentColumnAnimateStopRef = useRef<(() => void) | null>(null)
  const lastScrollTopRef = useRef(0)
  const useDocumentScrollRef = useRef(useDocumentScroll)
  const previousUseDocumentScrollRef = useRef(useDocumentScroll)
  const lastMainScrollTopRef = useRef(0)
  const scrollDirectionRef = useRef<'up' | 'down' | null>(null)
  const scrollDirectionStartRef = useRef(0)
  const assignShellRef = useCallback(
    (node: HTMLDivElement | null) => {
      setMainScrollRootNode(mainRef, node)
      setMainScrollRoot(node)
    },
    [mainRef],
  )
  useLayoutEffect(() => {
    useDocumentScrollRef.current = useDocumentScroll
    if (previousUseDocumentScrollRef.current === useDocumentScroll) return
    previousUseDocumentScrollRef.current = useDocumentScroll

    if (useDocumentScroll) {
      writeDocumentScrollTop(lastMainScrollTopRef.current)
      return
    }

    const preservedTop = lastMainScrollTopRef.current || readDocumentScrollTop()
    writeDocumentScrollTop(0)
    const main = readMainScrollRoot(mainRef)
    if (main) {
      main.scrollTop = preservedTop
    }
  }, [mainRef, useDocumentScroll])

  const handleImmersiveModeChange = useCallback(
    (enabled: boolean) => {
      if (enabled === immersiveMode) {
        return
      }
      const rect = contentMainRef.current?.getBoundingClientRect()
      contentColumnPreviousLeftRef.current = rect && Number.isFinite(rect.left) ? rect.left : null

      flushSync(() => {
        if (enabled && rect?.width && Number.isFinite(rect.width)) {
          setImmersiveColumnWidth(rect.width)
        }
        void updateSettings({ navigation: { immersiveMode: enabled } })
      })
    },
    [immersiveMode, updateSettings],
  )

  useEffect(
    () => () => {
      if (contentColumnFrameRef.current !== null) {
        window.cancelAnimationFrame(contentColumnFrameRef.current)
      }
      contentColumnAnimateStopRef.current?.()
    },
    [],
  )

  useLayoutEffect(() => {
    const previousLeft = contentColumnPreviousLeftRef.current
    if (previousLeft === null) {
      return
    }
    contentColumnPreviousLeftRef.current = null

    const node = contentMainRef.current
    if (!node) {
      return
    }

    // Measure the layout position without the current transform.
    const currentX = contentColumnX.get()
    if (currentX !== 0) {
      contentColumnX.set(0)
    }
    const nextLeft = node.getBoundingClientRect().left

    if (shouldReduceMotion) {
      contentColumnX.set(0)
      return
    }
    if (!Number.isFinite(nextLeft)) {
      return
    }
    const offset = getContentColumnOffset(previousLeft, nextLeft)
    if (offset === null) {
      contentColumnX.set(0)
      return
    }

    contentColumnAnimateStopRef.current?.()
    startContentColumnTransition({
      motionX: contentColumnX,
      offset,
      transition: immersiveColumnTransition,
      animateTo: (value, target, options) => {
        const playback = animate(value as never, target, options)
        contentColumnAnimateStopRef.current = () => playback.stop()
        return { stop: () => playback.stop() }
      },
      requestFrame: (callback) => {
        const frame = window.requestAnimationFrame((timestamp) => {
          if (contentColumnFrameRef.current === frame) {
            contentColumnFrameRef.current = null
          }
          callback(timestamp)
        })
        contentColumnFrameRef.current = frame
        return frame
      },
    })

    return () => {
      if (contentColumnFrameRef.current !== null) {
        window.cancelAnimationFrame(contentColumnFrameRef.current)
        contentColumnFrameRef.current = null
      }
      contentColumnAnimateStopRef.current?.()
      contentColumnAnimateStopRef.current = null
    }
  }, [contentColumnX, immersiveMode, shouldReduceMotion])

  useEffect(() => {
    if (!shouldReduceMotion) {
      return
    }
    contentColumnX.set(0)
  }, [contentColumnX, shouldReduceMotion])

  const backgroundEnabled = useAppSettings((s) => s.appearance.backgroundEnabled)
  const backgroundColor = useAppSettings((s) => s.appearance.backgroundColor)
  const backgroundImageUrl = useAppSettings((s) => s.appearance.backgroundImageUrl)
  const glassOpacity = useAppSettings((s) => s.appearance.glassOpacity)
  const glassBlur = useAppSettings((s) => s.appearance.glassBlur)
  const waterfallColumnCount = useAppSettings((s) => s.feed.waterfallColumnCount)

  const [cachedBackgroundEntry, setCachedBackgroundEntry] = useState<{
    url: string
    value: string
  } | null>(null)
  const cachedBackgroundImageUrl =
    cachedBackgroundEntry && cachedBackgroundEntry.url === backgroundImageUrl
      ? cachedBackgroundEntry.value
      : null

  useEffect(() => {
    if (!backgroundImageUrl) return
    getCachedImageUrl(backgroundImageUrl)
      .then((url) => setCachedBackgroundEntry({ url: backgroundImageUrl, value: url }))
      .catch(() => setCachedBackgroundEntry({ url: backgroundImageUrl, value: backgroundImageUrl }))
  }, [backgroundImageUrl])

  const glassStyle = useMemo<React.CSSProperties>(
    () =>
      ({
        '--xb-glass-opacity': glassOpacity / 100,
        '--xb-glass-blur': `${glassBlur}px`,
        '--xb-custom-bg': backgroundColor,
      }) as React.CSSProperties,
    [glassOpacity, glassBlur, backgroundColor],
  )

  const isGlassActive = glassBlur > 0 || glassOpacity < 100

  useEffect(() => {
    const portal = getUiPortalContainer()
    if (!portal) return
    if (isGlassActive) {
      portal.setAttribute('data-glass', '')
    } else {
      portal.removeAttribute('data-glass')
    }
    portal.style.setProperty('--xb-glass-opacity', `${glassOpacity / 100}`)
    portal.style.setProperty('--xb-glass-blur', `${glassBlur}px`)
    portal.style.setProperty('--xb-custom-bg', backgroundColor)
  }, [isGlassActive, glassOpacity, glassBlur, backgroundColor])

  const shellStyle = useMemo<CSSProperties>(
    () => ({
      ...glassStyle,
      ...(backgroundEnabled
        ? cachedBackgroundImageUrl
          ? {
              backgroundImage: `url(${cachedBackgroundImageUrl})`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              backgroundRepeat: 'no-repeat',
              backgroundAttachment: 'fixed',
            }
          : { backgroundColor }
        : {}),
    }),
    [backgroundEnabled, backgroundColor, cachedBackgroundImageUrl, glassStyle],
  )

  useEffect(() => {
    const main = readMainScrollRoot(mainRef)
    if (!useDocumentScroll && !main) {
      return
    }
    const onScroll = () => {
      const scrollTop = useDocumentScroll ? readDocumentScrollTop() : (main?.scrollTop ?? 0)
      lastMainScrollTopRef.current = scrollTop

      if (immersiveMode) {
        if (scrollTop <= 24) {
          setAreImmersiveHeadersHidden(false)
          scrollDirectionRef.current = null
          scrollDirectionStartRef.current = scrollTop
        } else {
          const delta = scrollTop - lastScrollTopRef.current
          const direction = delta > 0 ? 'down' : delta < 0 ? 'up' : null
          if (direction && direction !== scrollDirectionRef.current) {
            scrollDirectionRef.current = direction
            scrollDirectionStartRef.current = lastScrollTopRef.current
          }

          if (direction === 'down' && scrollTop - scrollDirectionStartRef.current >= 12) {
            setAreImmersiveHeadersHidden(true)
          }
          if (direction === 'up' && scrollDirectionStartRef.current - scrollTop >= 8) {
            setAreImmersiveHeadersHidden(false)
          }
        }
      }
      lastScrollTopRef.current = scrollTop

      const { pathname, search } = locationRef.current
      const key = mainScrollRestorationKey(pathname, search)
      const feedRoot = contentMainRef.current ?? main
      if (key) {
        savedMainScrollByRouteRef.current[key] = scrollTop

        // Save the ID of the first visible feed item in viewport
        const feedElements = Array.from(
          feedRoot?.querySelectorAll('[data-feed-id]') ?? [],
        ) as HTMLElement[]
        for (const element of feedElements) {
          const rect = element.getBoundingClientRect()
          if (rect.top >= -100 && rect.top < window.innerHeight) {
            const feedId = element.getAttribute('data-feed-id')
            if (feedId) {
              savedScrollAnchorByRouteRef.current[key] = feedId
            }
            break
          }
        }
      }
    }
    const offs: Array<() => void> = []
    if (useDocumentScroll) {
      window.addEventListener('scroll', onScroll, { passive: true })
      offs.push(() => window.removeEventListener('scroll', onScroll))
    }
    if (main) {
      main.addEventListener('scroll', onScroll, { passive: true })
      offs.push(() => main.removeEventListener('scroll', onScroll))
    }
    return () => {
      offs.forEach((off) => off())
    }
  }, [immersiveMode, mainRef, setAreImmersiveHeadersHidden, useDocumentScroll])

  useEffect(() => {
    lastScrollTopRef.current = readMainScrollRoot(mainRef)?.scrollTop ?? 0
    scrollDirectionRef.current = null
    scrollDirectionStartRef.current = lastScrollTopRef.current
  }, [immersiveMode, mainRef])

  useLayoutEffect(() => {
    const key = mainScrollRestorationKey(location.pathname, location.search)
    if (!key) return
    const isDocumentScroll = useDocumentScrollRef.current
    const main = readMainScrollRoot(mainRef)
    if (!isDocumentScroll && !main) return
    const y = savedMainScrollByRouteRef.current[key] ?? 0
    const anchorId = savedScrollAnchorByRouteRef.current[key]
    const readHeight = () => (isDocumentScroll ? readDocumentScrollHeight() : main!.scrollHeight)
    const restore = () => {
      const feedRoot = contentMainRef.current ?? main
      const anchor =
        anchorId && feedRoot
          ? (feedRoot.querySelector('[data-feed-id="' + anchorId + '"]') as HTMLElement | null)
          : null
      const targetTop = Math.max(0, anchor ? anchor.offsetTop - 100 : y)
      lastMainScrollTopRef.current = targetTop
      if (isDocumentScroll) {
        writeDocumentScrollTop(targetTop)
      } else {
        main!.scrollTop = targetTop
      }
    }
    restore()
    let lastHeight = readHeight()
    let stableChecks = 0
    let checks = 0
    let timerId = 0
    const check = () => {
      checks += 1
      const nextHeight = readHeight()
      if (nextHeight !== lastHeight) {
        restore()
        lastHeight = nextHeight
        stableChecks = 0
      } else {
        stableChecks += 1
      }
      if (stableChecks < 3 && checks < 20) timerId = window.setTimeout(check, 100)
    }
    timerId = window.setTimeout(check, 100)
    return () => window.clearTimeout(timerId)
  }, [location.pathname, location.search, mainRef])

  useEffect(() => {
    const workspace = workspaceRef.current
    if (!workspace) return
    const onWheel = (event: WheelEvent) => {
      forwardBlankAreaWheelToMainColumn(event, workspace, readMainScrollRoot(mainRef))
    }
    workspace.addEventListener('wheel', onWheel, { passive: false })
    return () => workspace.removeEventListener('wheel', onWheel)
  }, [mainRef])

  const contentWidthStyle =
    contentWidth === 'custom'
      ? ({ '--xb-content-width': `${customContentWidth}px` } as CSSProperties)
      : undefined
  const immersiveContentWidth = getContentWidthAdjustedMaxWidth(
    contentWidth,
    720,
    customContentWidth,
  )
  const activeImmersiveColumnWidth = immersiveColumnWidth
    ? `${immersiveColumnWidth}px`
    : immersiveContentWidth
  const chromeTransition = shouldReduceMotion
    ? reducedMotionChromeTransition
    : immersiveChromeTransition
  const railFade = {
    initial: { opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0 },
  }
  const exitRailFade = shouldReduceMotion
    ? railFade
    : {
        initial: { opacity: 0, scale: 0.96 },
        animate: { opacity: 1, scale: 1 },
        exit: { opacity: 0, scale: 0.98 },
      }

  if (multiColumnEnabled) {
    return (
      <ImmersiveHeaderHiddenContext.Provider value={false}>
        <div
          ref={workspaceRef}
          className="bg-background text-foreground flex h-screen overflow-hidden"
          style={shellStyle}
          data-glass={glassBlur > 0 || glassOpacity < 100 ? '' : undefined}
        >
          <a
            href="#xb-main-content"
            className="bg-background text-foreground focus-visible:ring-ring fixed top-2 left-2 z-[100] -translate-y-20 rounded-lg px-3 py-2 text-sm font-medium shadow-lg transition-transform outline-none focus-visible:translate-y-0 focus-visible:ring-3"
            onClick={(event) => {
              event.preventDefault()
              contentMainRef.current?.focus()
            }}
          >
            跳到主要内容
          </a>
          {shellLayout === 'threads' ? (
            <div
              className={cn('h-screen shrink-0', useDocumentScroll && 'sticky top-0 self-start')}
            >
              {navigationRail}
            </div>
          ) : null}
          <SortableColumnCanvas
            auxiliaryColumns={auxiliaryColumns}
            shellLayout={shellLayout}
            leading={
              shellLayout === 'x' ? (
                <div
                  className={cn(
                    'shrink-0',
                    useDocumentScroll ? 'sticky top-0 h-screen self-start' : 'h-full',
                  )}
                >
                  {navigationRail}
                </div>
              ) : null
            }
            columnWidthPx={columnWidthPx}
            focusedColumnId={focusedColumnId ?? null}
            canvasScrollLeft={canvasScrollLeft}
            onCanvasScrollLeftChange={onCanvasScrollLeftChange}
            shouldReduceMotion={Boolean(shouldReduceMotion)}
            assignMainScrollRef={assignShellRef}
            contentMainRef={contentMainRef}
            onMoveColumn={onMoveAuxiliaryColumn}
            onWidthColumn={onWidthAuxiliaryColumn}
            onMainWidthChange={onMainWidthChange}
            onRemoveColumn={onRemoveAuxiliaryColumn}
          >
            {children}
          </SortableColumnCanvas>
        </div>
      </ImmersiveHeaderHiddenContext.Provider>
    )
  }

  return (
    <ImmersiveHeaderHiddenContext.Provider value={immersiveMode && areImmersiveHeadersHidden}>
      <div
        className="bg-background text-foreground flex h-screen flex-col overflow-y-auto"
        ref={assignShellRef}
        style={shellStyle}
        data-glass={glassBlur > 0 || glassOpacity < 100 ? '' : undefined}
      >
        <a
          href="#xb-main-content"
          className="bg-background text-foreground focus-visible:ring-ring fixed top-2 left-2 z-[100] -translate-y-20 rounded-lg px-3 py-2 text-sm font-medium shadow-lg transition-transform outline-none focus-visible:translate-y-0 focus-visible:ring-3"
          onClick={(event) => {
            event.preventDefault()
            contentMainRef.current?.focus()
          }}
        >
          跳到主要内容
        </a>
        <div
          className={cn(
            'relative mx-auto flex w-full px-3 md:px-4',
            immersiveMode
              ? 'gap-0 [&_[data-shell-rail=left]]:absolute [&_[data-shell-rail=left]]:top-0 [&_[data-shell-rail=left]]:left-0 [&_[data-shell-rail=right]]:absolute [&_[data-shell-rail=right]]:top-0 [&_[data-shell-rail=right]]:right-0'
              : `gap-3 md:gap-4 ${waterfallColumnCount > 1 ? '' : contentWidthClass[contentWidth]}`,
          )}
          style={immersiveMode ? undefined : contentWidthStyle}
        >
          <AnimatePresence initial={false}>
            {immersiveMode ? (
              <motion.div
                key="immersive-exit-rail"
                className="fixed top-0 left-0 z-50 h-screen"
                initial={exitRailFade.initial}
                animate={exitRailFade.animate}
                exit={exitRailFade.exit}
                transition={
                  shouldReduceMotion ? chromeTransition : { ...chromeTransition, delay: 0.06 }
                }
                style={immersiveChromeStyle}
              >
                <ImmersiveExitRail onImmersiveModeChange={handleImmersiveModeChange} />
              </motion.div>
            ) : (
              <motion.div
                key="navigation-rail"
                data-shell-rail="left"
                className="sticky top-0 h-screen shrink-0"
                initial={railFade.initial}
                animate={railFade.animate}
                exit={railFade.exit}
                transition={chromeTransition}
                style={immersiveChromeStyle}
              >
                <NavigationRail
                  pageKind={pageKind}
                  viewingProfileUserId={viewingProfileUserId}
                  rewriteEnabled={rewriteEnabled}
                  theme={theme}
                  onRewriteEnabledChange={onRewriteEnabledChange}
                  onThemeChange={onThemeChange}
                  onSettingsOpen={onSettingsOpen}
                  onComposeOpen={onComposeOpen}
                  onSidebarCollapsedChange={onSidebarCollapsedChange ?? (() => undefined)}
                  onImmersiveModeChange={handleImmersiveModeChange}
                />
              </motion.div>
            )}
          </AnimatePresence>
          <motion.main
            id="xb-main-content"
            tabIndex={-1}
            ref={contentMainRef}
            className={cn('min-w-0 flex-1 pb-8', immersiveMode && 'mx-auto w-full')}
            style={{
              x: contentColumnX,
              ...(immersiveMode ? { maxWidth: activeImmersiveColumnWidth } : null),
            }}
          >
            {children}
          </motion.main>
          <AnimatePresence initial={false}>
            {!immersiveMode && showRightRail && (
              <motion.div
                key="right-rail"
                data-shell-rail="right"
                className="sticky top-0 hidden h-screen w-[240px] shrink-0 self-start pt-4 md:flex xl:w-[300px]"
                initial={railFade.initial}
                animate={railFade.animate}
                exit={railFade.exit}
                transition={chromeTransition}
                style={immersiveChromeStyle}
              >
                <RightRail onNavigateProfile={appShellContext.navigateToProfile} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <BackToTop scrollRoot={mainScrollRoot} />
      </div>
    </ImmersiveHeaderHiddenContext.Provider>
  )
}

export function RewritePausedCard({ onResume }: { onResume: () => void }) {
  const collapsed = useAppSettings((state) => state.navigation.xbEntryCollapsed)
  const updateSettings = useAppSettings((state) => state.updateSettings)
  const shouldReduceMotion = useReducedMotion()
  const bodyTransition = shouldReduceMotion
    ? undefined
    : 'grid-template-rows 280ms cubic-bezier(0.23, 1, 0.32, 1)'

  const toggleCollapsed = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    void updateSettings({
      navigation: { xbEntryCollapsed: !collapsed },
    })
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onResume()
    }
  }

  return (
    <div className="fixed bottom-4 left-4 z-2147483647">
      <div
        data-testid="xb-entry"
        data-state={collapsed ? 'collapsed' : 'expanded'}
        onClick={collapsed ? onResume : undefined}
        onKeyDown={collapsed ? handleKeyDown : undefined}
        role={collapsed ? 'button' : undefined}
        tabIndex={collapsed ? 0 : undefined}
        aria-label={collapsed ? '进入 xb 模式' : undefined}
        title={collapsed ? '进入 xb 模式' : undefined}
        className={cn(
          'bg-card/95 border-border/70 overflow-hidden shadow-lg shadow-black/5 backdrop-blur',
          'flex flex-col pl-3',
          collapsed ? 'w-[110px] rounded-[18px] py-0 pr-1' : 'w-[240px] rounded-lg py-3 pr-3',
          collapsed &&
            'cursor-pointer hover:bg-card focus-visible:ring-ring/50 focus-visible:ring-3 focus-visible:outline-none',
        )}
      >
        <div className="flex h-9 w-full items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="text-primary h-4 w-4 shrink-0" />
            <span className="text-sm font-semibold">xb</span>
          </div>
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? '展开 xb 模式' : '收起 xb 模式入口'}
            title={collapsed ? '展开 xb 模式' : '收起'}
            data-testid={collapsed ? 'xb-corner-expand' : 'xb-corner-collapse'}
            className={cn(
              'text-muted-foreground hover:text-foreground hover:bg-muted',
              'relative inline-flex size-8 items-center justify-center rounded-full',
              'after:absolute after:top-1/2 after:left-1/2 after:size-10 after:-translate-x-1/2 after:-translate-y-1/2',
              'transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.96]',
            )}
          >
            {collapsed ? (
              <Maximize2 className="h-3.5 w-3.5" />
            ) : (
              <Minimize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
        <div
          className={cn('grid', collapsed ? 'grid-rows-[0fr]' : 'grid-rows-[1fr]')}
          style={{ transition: bodyTransition }}
        >
          <div className="overflow-hidden">
            <div
              data-testid="xb-entry-body"
              className={cn(
                'flex flex-col gap-2',
                shouldReduceMotion
                  ? undefined
                  : 'transition-opacity duration-[280ms] ease-[cubic-bezier(0.23,1,0.32,1)]',
              )}
              style={{ opacity: collapsed ? 0 : 1 }}
            >
              <p className="text-muted-foreground text-xs leading-snug">
                一键切换「更清爽、更 X 的」超级体验
              </p>
              <button
                type="button"
                onClick={onResume}
                data-testid="xb-entry-cta"
                className={cn(
                  'bg-primary text-primary-foreground hover:bg-primary/90',
                  'inline-flex items-center justify-between rounded-md px-3 py-1.5 text-sm font-medium',
                  'transition-transform duration-150 ease-out active:scale-[0.96]',
                )}
              >
                <span>Let&apos;s xb!</span>
                <Zap className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
