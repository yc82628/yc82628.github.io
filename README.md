# Web-Portfolio
This is a fun side project that I am planning to use as a journal to show my journey as a programmer. I will continue to improve the website itself, stay tune and look to enjoy how my journey has unfold throughout my life.

Please check it out and give me feedbacks on your opinion about it: https://yuchuan.vercel.app/

## Animated background
Every page has an animated particle background: a field of small particles gathers into a glowing ring that follows your mouse, and drifts across the page on its own when the mouse is still. Hold the mouse button on an empty spot and let go to make the particles burst outward.

- **Light mode:** the Magnet preset (violet and pink)
- **Dark mode:** the Orbit preset (icy blues, with a slowly spinning ring)

It switches with the light/dark toggle, uses fewer particles and a dimmer layer on phones, and the site works normally without it if a browser doesn't support WebGL2.

The background is the [Antigravity](https://reactbits.dev/tools/background-studio?bg=antigravity) component from [React Bits](https://reactbits.dev) by David Haz, ported to plain JavaScript in `background.js`. It is used under the React Bits licence (MIT + Commons Clause), which is included at the top of that file.

## Pong game AI
`pong.html` plays against rule-based, predictive, adaptive and neural-net opponents, all in the browser (`demos/pong.js`). The optional commentary uses the Vercel function `api/commentary.js`, which calls the Claude API. To turn it on, add an `ANTHROPIC_API_KEY` environment variable in the Vercel project settings and redeploy. Without the key the game works normally and the commentator reports that it is offline.
