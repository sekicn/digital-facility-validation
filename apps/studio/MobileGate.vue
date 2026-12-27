<template>
  <main class="mobile-entry" aria-labelledby="mobile-entry-title">
    <section class="mobile-entry-card">
      <div class="mobile-entry-brand" aria-label="空间工坊 Space Workshop">
        <span class="mobile-entry-mark" aria-hidden="true" />
        <strong>空间工坊</strong>
        <small>SPACE WORKSHOP</small>
      </div>
      <p class="mobile-entry-kicker">手机 · 只读查看</p>
      <h1 id="mobile-entry-title">请在电脑上搭建</h1>
      <p class="mobile-entry-lead">请用电脑搭建，手机请打开已发布的查看链接</p>
      <p class="mobile-entry-hint">
        请向项目管理员获取合法查看链接。此页面不会登录、修改场景或列出私有发布。
      </p>
    </section>
  </main>
</template>

<style scoped>
.mobile-entry {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  place-items: center;
  width: 100%;
  min-height: 100dvh;
  padding: 24px;
  color: #e5eef3;
  background: radial-gradient(circle at 50% 25%, #163746 0, #091923 46%, #07121a 100%);
}
.mobile-entry-card {
  width: min(100%, 460px);
  padding: 30px;
  border: 1px solid #315363;
  border-radius: 18px;
  background: rgb(8 25 36 / 0.94);
  box-shadow: 0 20px 70px rgb(0 0 0 / 0.28);
}
.mobile-entry-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-bottom: 24px;
  border-bottom: 1px solid #294553;
}
.mobile-entry-brand strong {
  font-size: 17px;
  letter-spacing: 0.04em;
}
.mobile-entry-brand small {
  margin-left: auto;
  color: #79d6d0;
  font-size: 10px;
  letter-spacing: 0.12em;
}
.mobile-entry-mark {
  width: 25px;
  height: 25px;
  border: 2px solid #70d6d0;
  border-radius: 7px;
  box-shadow: inset 0 0 0 5px #123d49;
}
.mobile-entry-kicker {
  margin: 30px 0 8px;
  color: #79d6d0;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.08em;
}
h1 {
  margin: 0;
  font-size: clamp(25px, 7vw, 32px);
  line-height: 1.3;
}
.mobile-entry-lead {
  margin: 18px 0 0;
  color: #e5eef3;
  font-size: 17px;
  line-height: 1.8;
}
.mobile-entry-hint {
  margin: 20px 0 0;
  color: #a9bfcc;
  font-size: 14px;
  line-height: 1.8;
}
@media (max-width: 420px) {
  .mobile-entry {
    padding: 18px;
  }
  .mobile-entry-card {
    padding: 24px;
  }
  .mobile-entry-brand small {
    display: none;
  }
}
</style>
