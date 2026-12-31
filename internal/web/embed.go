package web

import _ "embed"

//go:embed index.html
var IndexHTML []byte

//go:embed app.css
var AppCSS []byte

//go:embed regions.js
var RegionsJS []byte

//go:embed render.js
var RenderJS []byte

//go:embed auth.js
var AuthJS []byte

//go:embed app.js
var AppJS []byte

//go:embed favicon.svg
var FaviconSVG []byte

//go:embed favicon.ico
var FaviconICO []byte

//go:embed apple-touch-icon.png
var AppleTouchIconPNG []byte
