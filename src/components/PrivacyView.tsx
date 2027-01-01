import { useI18n } from '../i18n';

export function PrivacyView({ onBack }: { onBack: () => void }) {
  const { isEn } = useI18n();

  if (isEn) {
    return (
      <div className="max-w-3xl mx-auto bg-white rounded-[20px] p-7 sm:p-10 space-y-7 text-xs leading-relaxed text-[#52525B]">
        <div className="flex items-start justify-between gap-4 pb-5 border-b border-[#F2F2EE]">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-[#D94E1F]">
              Privacy Policy · Terms of Service · Refund Policy
            </div>
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#18181B] mt-1">
              CyclingHub Privacy Policy &amp; Data Compliance
            </h1>
            <p className="text-[11px] text-[#A1A1AA] mt-1.5">
              Last updated: December 2026 · Applies to: https://hub.cycline.top
            </p>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="btn-surface px-3.5 py-1.5 rounded-lg font-medium shrink-0"
          >
            Back Home
          </button>
        </div>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-[#111214]">1. Information We Collect</h2>
          <p>
            CyclingHub collects only the minimum data required to deliver structured power workouts,
            ride analytics, and adaptive cycling coaching:
          </p>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Account &amp; Athlete Profile</strong>: Login email (or authorized platform
              identifier), display nickname, and optional athlete metrics you enter (FTP, body
              weight, gender, age group, and region).
            </li>
            <li>
              <strong>Cycling Activity Data</strong>: Ride summaries and power, heart rate, cadence,
              and elevation time-series streams imported only after you explicitly connect
              Intervals.icu, Strava, or upload raw <code>.fit</code> / <code>.zip</code> files.
            </li>
            <li>
              <strong>Credential Security</strong>: All OAuth access/refresh tokens and API keys
              are encrypted at rest on the server using <strong>AES-256-GCM</strong> and are never
              exposed in plaintext to the browser or third parties.
            </li>
          </ul>
        </section>

        <section className="space-y-3 p-5 sm:p-6 rounded-2xl bg-[#F7F7F5] border border-[#ECECE7]">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-sm font-bold text-[#111214]">
              2. Strava API Data Protection &amp; Scope Disclosure
            </h2>
            <span className="text-[10px] font-semibold uppercase tracking-wide text-[#FC5200] bg-white px-2.5 py-0.5 rounded-full">
              Strava API Agreement Compliant
            </span>
          </div>
          <p>
            CyclingHub strictly adheres to the Strava API Agreement (including the 2024–2026 Data
            Protection and AI/ML restrictions):
          </p>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Exact OAuth Scopes Requested</strong>:
              <ul className="list-circle pl-5 mt-1 space-y-1">
                <li>
                  <code>read</code> — read your basic Strava athlete profile (name, athlete ID) to
                  identify your connected account.
                </li>
                <li>
                  <code>activity:read_all</code> — read your cycling activities (including rides
                  marked private/followers-only) and associated power/HR/elevation streams so we can
                  build your personal power curve, key efforts, and training calendar.
                </li>
                <li>
                  <code>activity:write</code> (<em>optional, opt-in only</em>) —{' '}
                  <strong>OFF by default</strong>. Only used if you explicitly enable Strava ride
                  description writeback, and revocable at any time.
                </li>
              </ul>
            </li>
            <li>
              <strong>Strictly Private to the Authenticated Athlete</strong>: Strava activity data
              and streams are isolated strictly inside your own account. They are{' '}
              <strong>never</strong> displayed to, shared with, or accessible by any other user.
            </li>
            <li>
              <strong>Excluded from Cross-User Benchmarks &amp; Cohorts</strong>: Strava-derived
              activities are flagged with a strict isolation lock (<code>isStravaDerived</code>) and
              are <strong>never</strong> aggregated into any cross-user benchmark, leaderboard, or
              cohort comparison pool. Our anonymous cohort strictly excludes all Strava data.
            </li>
            <li>
              <strong>Zero AI / ML Training, Inference, or LLM Prompting</strong>: Data obtained from
              the Strava API (<code>isStravaDerived</code>) is processed exclusively by deterministic
              mathematical and physiological formulas (Critical Power windows, Normalized Power, TSS,
              zone distribution, and rule-based ride summaries). Strava API data is{' '}
              <strong>never</strong> transmitted as input, prompt, context, embedding, or RAG
              payload to any external artificial intelligence, machine learning, or Large Language
              Model (LLM) service, and is <strong>never</strong> used to train, fine-tune, ground,
              or evaluate any AI/ML model.
            </li>
            <li>
              <strong>Non-Destructive Ride Descriptions</strong>: When optional description
              writeback is enabled by you, CyclingHub wraps its summary inside explicit delimiter
              markers and preserves all of your own handwritten notes outside those markers. If you
              manually remove our block on Strava, we respect your preference and stop overwriting
              it.
            </li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-[#111214]">
            3. Intervals.icu &amp; Local .FIT File Data
          </h2>
          <p>
            When you connect Intervals.icu or upload local <code>.fit</code> files, your ride data
            is processed to compute continuous Critical Power (CP) windows, outdoor work blocks,
            %FTP structured workouts, and daily nutrition budgets. Only de-identified aggregate
            features from non-Strava sources (with zero personal identifiers) may be used to
            calibrate anonymous cohort percentile curves.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-bold text-[#111214]">
            4. Data Retention, 1-Click Disconnect &amp; Deletion
          </h2>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Retention</strong>: Your account data and synced activities are retained only
              while your account remains active and connected.
            </li>
            <li>
              <strong>1-Click Disconnect</strong>: Clicking <em>Disconnect Strava</em> (or
              disconnecting Intervals.icu) inside <strong>Connections</strong> immediately revokes
              our OAuth tokens and permanently purges cached Strava tokens and Strava-derived
              activity data from our server SQLite store. Revoking access in your Strava account
              settings triggers the same immediate cleanup automatically via Strava deauthorization
              webhooks.
            </li>
            <li>
              <strong>Full Account Deletion</strong>: Email{' '}
              <a
                href="mailto:support@cycline.top"
                className="text-[#D94E1F] font-medium hover:underline"
              >
                support@cycline.top
              </a>{' '}
              from your registered email address to request permanent deletion of your account and
              all stored server records within 7 business days.
            </li>
          </ul>
        </section>

        <section className="space-y-2 pt-4 border-t border-[#F2F2EE]">
          <h2 className="text-sm font-bold text-[#111214]">5. Terms of Service</h2>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Service Description</strong>: CyclingHub provides cycling workout libraries,
              power analytics, training calendars, adaptive training coaching recommendations, and race
              fueling guidance for individual endurance athletes.
            </li>
            <li>
              <strong>Training &amp; Health Disclaimer</strong>: Coaching, FTP estimates, and
              nutrition guidance are informational training tools and do not constitute medical
              advice. Always consult a qualified physician before beginning high-intensity exercise.
            </li>
            <li>
              <strong>Acceptable Use</strong>: You agree not to scrape, resell, share paid access
              credentials, or abuse API endpoints. CyclingHub reserves the right to suspend accounts
              engaging in automated abuse or unauthorized redistribution.
            </li>
            <li>
              <strong>Third-Party Services</strong>: Integrations with Strava, Intervals.icu,
              Garmin, COROS, Wahoo, and Zwift remain governed by each provider&apos;s own terms and
              API limits.
            </li>
          </ul>
        </section>

        <section className="space-y-2 p-5 rounded-2xl bg-[#FAF9F6] border border-[#ECECE7]">
          <h2 className="text-sm font-bold text-[#111214]">6. 7-Day Refund Policy</h2>
          <p>
            We stand behind CyclingHub Pro. For all direct digital purchases and subscriptions:
          </p>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>No-Hassle 7-Day Guarantee</strong>: If you are not satisfied with CyclingHub
              Pro for any reason within <strong>7 calendar days</strong> of your initial purchase,
              contact us for a full refund — no complicated hoops required.
            </li>
            <li>
              <strong>How to Request</strong>: Email{' '}
              <a
                href="mailto:support@cycline.top"
                className="text-[#D94E1F] font-medium hover:underline"
              >
                support@cycline.top
              </a>{' '}
              with your account email and order receipt ID. Approved refunds are processed back to
              the original payment method within 3–7 business days.
            </li>
            <li>
              <strong>Cancellation</strong>: You may cancel recurring renewals at any time before
              the next billing cycle; access continues through the end of your paid period.
            </li>
          </ul>
        </section>

        <section className="pt-2 text-[#111214] font-medium">
          Support &amp; Privacy Inquiries:{' '}
          <a href="mailto:support@cycline.top" className="text-[#D94E1F] hover:underline">
            support@cycline.top
          </a>{' '}
          · WeChat: <span className="select-all">dozetozu</span> · Website: https://hub.cycline.top
        </section>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto bg-white rounded-[20px] p-7 sm:p-10 space-y-6 text-xs leading-relaxed text-[#71717A]">
      <div className="flex items-start justify-between gap-4 pb-5 border-b border-[#F2F2EE]">
        <div>
          <div className="text-[11px] font-medium uppercase tracking-wider text-[#D94E1F]">
            Privacy Policy &amp; Data Compliance
          </div>
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#18181B] mt-1">
            CyclingHub 隐私政策与第三方数据合规说明
          </h1>
          <p className="text-[11px] text-[#A1A1AA] mt-1.5">最后更新：2026 年 12 月 · 适用站点：https://hub.cycline.top</p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="btn-surface px-3.5 py-1.5 rounded-lg font-medium shrink-0"
        >
          返回首页
        </button>
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-bold text-[#111214]">1. 我们收集哪些信息 / Information We Collect</h2>
        <p>
          CyclingHub 仅收集为您提供骑行功率课表、训练分析与备赛规划所必需的最小化数据：
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong>账号信息</strong>：登录邮箱（或授权平台公开标识）、昵称与您主动填写的体能参数（FTP、体重、性别、年龄组、省市）。</li>
          <li><strong>骑行训练数据</strong>：在您明确授权后，从 Intervals.icu、Strava 或您主动上传的 `.fit` 文件中读取的骑行活动与功率/心率/海拔时间序列。</li>
          <li><strong>凭据安全</strong>：所有 OAuth 访问令牌（Access Token / Refresh Token）与 API Key 均在服务端采用 AES-256-GCM 加密存储，绝不明文暴露至前端浏览器或第三方。</li>
        </ul>
      </section>

      <section className="space-y-2 p-5 rounded-2xl bg-[#F7F7F5]">
        <h2 className="text-sm font-bold text-[#111214]">2. Strava API 数据专项合规承诺 / Strava Data Compliance</h2>
        <p>
          CyclingHub 严格遵守最新版 Strava API Agreement（含 2024–2026 更新条款）：
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>
            <strong>权限范围最小化（Scopes）</strong>：默认仅请求 <code>read</code> 与 <code>activity:read_all</code> 用于读取个人资料与骑行功率流；<code>activity:write</code> 为可选开关，默认<strong>关闭</strong>，随时可撤销。
          </li>
          <li>
            <strong>仅限本人可见（Private to Authenticated Athlete）</strong>：通过 Strava API 获取的骑行活动与功率流严格隔离于您个人账号空间内，<strong>绝不</strong>向任何其他用户展示，也<strong>绝不</strong>进入跨用户全国百分位统计或排行榜计算池。
          </li>
          <li>
            <strong>严禁用于 AI / 机器学习训练、推理或大模型输入（Zero AI/ML Training, Inference &amp; LLM Prompting）</strong>：通过 Strava API 获取的数据（<code>isStravaDerived</code>）仅在本地通过确定性数学与运动生理公式处理（连续时间窗临界功率 CP、标准化功率 NP、TSS、功率区间分布与规则摘要）。我们<strong>绝不</strong>将任何 Strava API 数据作为输入、Prompt、上下文、向量 Embedding 或 RAG 载荷发送给任何外部人工智能、机器学习或大语言模型（LLM）服务，也<strong>绝不</strong>用于训练、微调、校准或评估任何 AI/ML 模型。
          </li>
          <li>
            <strong>无损简介写入</strong>：仅在您主动开启 Strava 简介自动生成功能时，才会在保留您原始手写文本的前提下追加骑行摘要块；若您手动删除摘要块，系统会自动尊重偏好停止覆盖。
          </li>
          <li>
            <strong>即时取消授权与清除</strong>：您在 CyclingHub「连接中心」点击断开 Strava，或在 Strava 账户设置中取消对 CyclingHub 的授权（经由 Strava Webhook 通知）后，我们将立即撤销并删除对应的 Strava 令牌与缓存的 Strava 活动数据。
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-bold text-[#111214]">3. Intervals.icu 与本地 .FIT 数据使用</h2>
        <p>
          您授权连接 Intervals.icu 或手动上传 `.fit` 原文件后，数据用于生成个人连续时间窗功率曲线、室外做功块分析、结构化 `%FTP` 课表下发与周期营养建议。仅来自非 Strava 合规来源的匿名统计特征（不含个人身份信息）可能用于校准全国分群能力分布。
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-bold text-[#111214]">4. 服务条款、7 天退款与联系我们</h2>
        <p>
          您随时可以在「连接中心」断开任意第三方平台连接，或通过邮件联系我们申请彻底注销账号及清除全部服务器存储数据。若对 Pro 会员订单有疑问，首次购买 7 个自然日内可发邮件申请全额退款。
        </p>
        <p className="text-[#111214] font-medium">
          联系与隐私事务支持：support@cycline.top · 微信：<span className="select-all">dozetozu</span> · 网站：https://hub.cycline.top
        </p>
      </section>
    </div>
  );
}
