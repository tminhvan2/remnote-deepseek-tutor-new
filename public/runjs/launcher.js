(async () => {
  if (!globalThis.DeepSeekRunJS) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://localhost-remnote-deepseek-tutor.vercel.app/runjs/deepseek-runjs.js';
      script.onload = resolve;
      script.onerror = () => reject(new Error('Không tải được DeepSeek Tutor. Kiểm tra mạng rồi bấm chạy lại.'));
      document.head.appendChild(script);
    });
  }
  await globalThis.DeepSeekRunJS.mount(plugin, {
    scriptRemId: typeof widgetContext !== 'undefined' ? widgetContext?.remId : undefined,
  });
})().catch(error => {
  console.error('DeepSeek Run JS:', error.message);
  plugin.app.toast('DeepSeek Tutor: ' + error.message);
});
