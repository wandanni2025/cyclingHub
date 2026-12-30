import { Component, type ErrorInfo, type ReactNode } from 'react';
import { getCurrentLocale } from '../i18n';
import { analytics } from '../services/analytics';
import { offlineCache } from '../services/offlineCache';

interface ErrorBoundaryProps {
  children: ReactNode;
  variant?: 'page' | 'modal';
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[CyclingHub ErrorBoundary]', error, info.componentStack);
    const variant = this.props.variant || 'page';
    const stackLine =
      String(info?.componentStack || '')
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean) || '';
    // Self-heal poisoned local cache immediately so reloading/retrying never loops
    if (variant === 'page') {
      offlineCache.clearAll();
    }
    analytics.trackImmediate('client_render_error', {
      variant,
      errorName: String(error?.name || 'Error').slice(0, 40),
      errorCategory: analytics.classifyError(error),
      message: String(error?.message || error || '').slice(0, 140),
      component: stackLine.slice(0, 80),
    });
  }

  handleReload = () => {
    if ((this.props.variant || 'page') === 'page') {
      offlineCache.clearAll();
    }
    window.location.reload();
  };

  handleRetry = () => {
    if ((this.props.variant || 'page') === 'page') {
      offlineCache.clearAll();
    }
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.error) return this.props.children;

    const isModal = this.props.variant === 'modal';
    const isEn = getCurrentLocale() === 'en';
    const content = (
      <div className="max-w-md w-full bg-white rounded-[22px] p-6 shadow-xl space-y-4 text-center">
        <div className="text-[11px] font-medium tracking-wider uppercase text-[#D94E1F]">
          {isEn ? 'Page update required' : '页面资源需要更新'}
        </div>
        <h2 className="font-editorial text-xl font-bold text-[#18181B]">
          {isEn
            ? isModal
              ? 'Could not load this dialog'
              : 'Something went wrong while rendering'
            : isModal
              ? '弹窗加载遇到一点问题'
              : '页面渲染遇到一点问题'}
        </h2>
        <p className="text-xs text-[#71717A] leading-relaxed">
          {isEn
            ? 'A new version of CyclingHub may have just been deployed, or a temporary network hiccup interrupted loading. Refreshing should fix it.'
            : '可能是站点刚刚更新了新版本，或者临时网络抖动导致脚本未完整加载。刷新一下即可恢复。'}
        </p>
        <div className="flex items-center justify-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={this.handleReload}
            className="btn-primary px-4 py-2 rounded-[10px] text-xs font-medium"
          >
            {isEn ? 'Refresh page' : '刷新页面'}
          </button>
          <button
            type="button"
            onClick={this.handleRetry}
            className="btn-surface px-4 py-2 rounded-[10px] text-xs font-medium"
          >
            {isEn ? (isModal ? 'Close' : 'Retry') : isModal ? '关闭弹窗' : '重试'}
          </button>
        </div>
      </div>
    );

    if (isModal) {
      return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111214]/40 backdrop-blur-[3px]"
          onClick={this.handleRetry}
        >
          <div onClick={(e) => e.stopPropagation()}>{content}</div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-[#F6F6F3] flex items-center justify-center p-6">
        {content}
      </div>
    );
  }
}
