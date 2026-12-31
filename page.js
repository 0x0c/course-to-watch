{
  "use strict";
  // 時計のアプリは、?v=3を付けてこのページを開く。
  const FROM_WATCH = new URLSearchParams(location.search).get("v") === "3";
  // 地図データの範囲(西,南,東,北)。MakefileのAREAと同じ。
  const AREA = [139.712, 35.636, 139.822, 35.726];
  const $ = (id) => document.getElementById(id);
  let course = null;

  // GPXの、トラック、なければルートの、最初の1本。
  function read(xml) {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const all = (from, tag) => [...from.getElementsByTagNameNS("*", tag)];
    if (all(doc, "parsererror").length) throw new Error("GPXとして読めません。別のファイルを選んでください。");
    for (const [kind, point] of [["trk", "trkpt"], ["rte", "rtept"]]) {
      const lines = all(doc, kind).map((line) => ({
        name: [...line.children].find((e) => e.localName === "name")?.textContent.trim().replace(/\s+/g, " ") || "",
        points: all(line, point).map((e) => [parseFloat(e.getAttribute("lat")), parseFloat(e.getAttribute("lon"))]),
      })).filter((line) => line.points.length > 1);
      if (!lines.length) continue;
      if (lines[0].points.some(([la, lo]) => !(Math.abs(la) <= 85 && Math.abs(lo) <= 180))) {
        throw new Error("GPXの点に、緯度か経度が正しく入っていません。");
      }
      return { ...lines[0], more: lines.length > 1 };
    }
    throw new Error("このファイルには経路が入っていません。");
  }

  function draw(points) {
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
    const scale = Math.min(288 / (w || 1), 188 / (h || 1));
    const at = ([x, y]) => [160 + (x - x0 - w / 2) * scale, 110 + (y - y0 - h / 2) * scale].map((v) => v.toFixed(1));
    const d = "M" + points.map((p) => at(p).join(" ")).join("L");
    $("edge").setAttribute("d", d);
    $("path").setAttribute("d", d);
    for (const [id, p] of [["start", points[0]], ["goal", points[points.length - 1]]]) {
      const [x, y] = at(p);
      $(id).setAttribute("cx", x);
      $(id).setAttribute("cy", y);
    }
  }

  $("file").addEventListener("change", async () => {
    const file = $("file").files[0];
    if (!file) return;
    $("error").hidden = $("course").hidden = true;
    document.body.className = "";
    try {
      const gpx = read(await file.text());
      course = Course.convert(gpx.points, AREA);
      draw(course.points);
      $("name").value = (gpx.name || file.name.replace(/\.[^.]*$/, "")).slice(0, 40);
      $("about").textContent = `${(course.metres / 1000).toFixed(1)} km`;
      const notes = [];
      if (gpx.more) notes.push("経路が複数あるので、最初の1本だけを使います。");
      if (course.tolerance > 2) notes.push(`長いコースなので、線を簡略にしました。ずれは最大${Math.round(course.tolerance)} mです。`);
      if (course.outside > course.metres * 0.9999) notes.push("コース全体が地図の範囲の外です。線だけが出て、道は出ません。");
      else if (course.outside > 0) notes.push(`${(course.outside / 1000).toFixed(1)} kmは地図の範囲の外です。そこでは線だけが出て、道は出ません。`);
      if (!FROM_WATCH) notes.push("時計に送るには、時計のTokyo Mapのメニューで「Course」「From phone」の順に選び、スマートフォンに届く通知からこのページを開いてください。");
      $("note").textContent = notes.join("\n");
      $("send").hidden = !FROM_WATCH;
      $("course").hidden = false;
      document.body.className = "chosen";
    } catch (error) {
      $("error").textContent = error.message;
      $("error").hidden = false;
    }
    $("file").value = "";
  });

  $("send").addEventListener("click", () => {
    // 値の区切りと同じ文字は、符号にしても途中で区切りに戻る。全角にして渡す。
    const name = ($("name").value.trim() || "Course")
      .replace(/[%&=?#+]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
    const values = { n: name, k: (course.metres / 1000).toFixed(1),
                     l: course.text.length, d: course.text };
    // このアドレスは開かれない。Garmin Connectが値だけを受け取り、時計へ渡す。
    location.href = "http://localhost/?" + Object.entries(values)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
  });
}
