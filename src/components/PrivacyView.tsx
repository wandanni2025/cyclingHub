export function PrivacyView({ onBack }: { onBack: () => void }) {
  return (
    <div className="max-w-3xl mx-auto bg-white border border-[#E5E4DF] rounded-2xl p-7 sm:p-10 space-y-6 text-xs leading-relaxed text-[#5E626B]">
      <div className="flex items-start justify-between gap-4 pb-5 border-b border-[#F1F0EB]">
        <div>
          <div className="text-[11px] font-medium uppercase tracking-wider text-[#D94E1F]">
            Privacy Policy & Data Compliance
          </div>
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#111214] mt-1">
            CyclingHub 隐私政策与第三方数据合规说明
          </h1>
          <p className="text-[11px] text-[#8C9099] mt-1.5">最后更新：2026 年 12 月 · 适用站点：https://hub.cycline.top</p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="px-3.5 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] font-medium shrink-0"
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

      <section className="space-y-2 p-4 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
        <h2 className="text-sm font-bold text-[#111214]">2. Strava API 数据专项合规承诺 / Strava Data Compliance</h2>
        <p>
          CyclingHub 严格遵守最新版 Strava API Agreement（含 2024–2026 更新条款）：
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>
            <strong>仅限本人可见（Private to Authenticated Athlete）</strong>：通过 Strava API 获取的骑行活动与功率流严格隔离于您个人账号空间内，<strong>绝不</strong>向任何其他用户展示，也<strong>绝不</strong>进入跨用户全国百分位统计或排行榜计算池。
          </li>
          <li>
            <strong>严禁用于 AI / 机器学习模型训练（No AI/ML Training）</strong>：我们绝不使用任何来自 Strava API 的数据训练、微调或评估任何人工智或机器学习模型。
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
        <h2 className="text-sm font-bold text-[#111214]">4. 数据删除与联系我们 / Deletion & Contact</h2>
        <p>
          您随时可以在「连接中心」断开任意第三方平台连接，或通过邮件联系我们申请彻底注销账号及清除全部服务器存储数据。
        </p>
        <p className="text-[#111214] font-medium">
          联系与隐私事务支持：support@cycline.top · 网站：https://hub.cycline.top
        </p>
      </section>
    </div>
  );
}
