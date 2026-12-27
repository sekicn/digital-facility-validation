<script setup lang="ts">
defineProps<{ onRetry: () => void }>()
</script>

<template>
  <main class="startup-failure" aria-labelledby="startup-failure-title">
    <section class="startup-failure-card" role="alert">
      <small>空间工坊 · 启动提示</small>
      <h1 id="startup-failure-title">页面暂时无法加载</h1>
      <p>请检查网络连接，然后点击重新加载。当前查询和访问权限不会改变。</p>
      <button type="button" @click="onRetry">重新加载</button>
      <small>不会自动重复刷新。发布内容仍需原有合法链接和权限。</small>
    </section>
  </main>
</template>

<style scoped>
.startup-failure {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  place-items: center;
  width: 100%;
  min-height: 100dvh;
  padding: 24px;
  color: #e5eef3;
  background: #07121a;
}
.startup-failure-card {
  display: grid;
  gap: 18px;
  width: min(100%, 440px);
  padding: 28px;
  border: 1px solid #a95c68;
  border-radius: 16px;
  background: #101d27;
}
h1 {
  margin: 0;
  font-size: 26px;
  line-height: 1.4;
}
p {
  margin: 0;
  color: #c4d3df;
  font-size: 15px;
  line-height: 1.8;
}
button {
  min-height: 44px;
  color: #fff;
  background: #527ff5;
}
button:hover {
  background: #6690f7;
}
.startup-failure-card > small {
  color: #a9bfcc;
  line-height: 1.7;
}
@media (max-width: 420px) {
  .startup-failure {
    padding: 18px;
  }
  .startup-failure-card {
    padding: 22px;
  }
}
</style>
