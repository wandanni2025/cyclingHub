import { Component, type ErrorInfo, type ReactNode } from 'react';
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
    const content = (
      <div className="max-w-md w-full bg-white border border-[#E5E4DF] rounded-2xl p-6 shadow-xl space-y-4 text-center">
        <div className="text-[11px] font-medium tracking-wider uppercase text-[#D94E1F]">
          页面资源需要更新
        </div>
        <h2 className="font-editorial text-xl font-bold text-[#111214]">
          {isModal ? '弹窗加载遇到一点问题' : '页面渲染遇到一点问题'}
        </h2>
        <p className="text-xs text-[#5E626B] leading-relaxed">
          可能是站点刚刚更新了新版本，或者临时网络抖动导致脚本未完整加载。刷新一下即可恢复。
        </p>
        <div className="flex items-center justify-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={this.handleReload}
            className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
          >
            刷新页面
          </button>
          <button
            type="button"
            onClick={this.handleRetry}
            className="px-4 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium transition-colors"
          >
            {isModal ? '关闭弹窗' : '重试'}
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
