const TOKEN_REFRESH_BEFORE_EXPIRY = 3 * 60;
const DEFAULT_VOICE = "zh-CN-XiaoxiaoNeural";
const DEFAULT_OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";

let tokenInfo = {
    endpoint: null,
    token: null,
    expiredAt: null
};

export default {
    async fetch(request, env, ctx) {
        return handleRequest(request, env);
    }
};

async function handleRequest(request, env) {
    if (request.method === "OPTIONS") {
        return handleOptions(request);
    }

    const { pathname } = new URL(request.url);

    // 健康检查
    if (pathname === "/" || pathname === "/health") {
        return jsonResponse({ status: "ok", endpoint: "/v1/audio/speech" });
    }

    // 纯 TTS API 代理入口
    if (pathname === "/v1/audio/speech") {
        if (request.method !== "POST") {
            return jsonError("Method Not Allowed", "invalid_request_error", "method", "method_not_allowed", 405);
        }

        // 可选鉴权：若在 Cloudflare Workers 中配置了 API_KEY 环境变量，则校验请求头
        if (env?.API_KEY && !verifyApiKey(request, env.API_KEY)) {
            return jsonError("Invalid API key", "authentication_error", "authorization", "invalid_api_key", 401);
        }

        try {
            const contentType = request.headers.get("content-type") || "";
            if (contentType.includes("multipart/form-data")) {
                return await handleFileUpload(request);
            }

            const body = await request.json();
            const {
                input,
                voice = DEFAULT_VOICE,
                speed = 1.0,
                volume = 0,
                pitch = 0,
                style = "general",
                response_format
            } = body || {};

            const outputFormat = resolveOutputFormat(response_format);
            return await synthesizeSpeech(input, voice, speed, pitch, volume, style, outputFormat);
        } catch (error) {
            console.error("TTS Error:", error);
            return jsonError(error.message || "Bad Request", "api_error", null, "tts_error", 500);
        }
    }

    return jsonError("Not Found", "invalid_request_error", null, "not_found", 404);
}

function verifyApiKey(request, expectedKey) {
    const authHeader = request.headers.get("Authorization") || "";
    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const apiKeyHeader = (request.headers.get("x-api-key") || "").trim();
    return bearerToken === expectedKey || apiKeyHeader === expectedKey;
}

function resolveOutputFormat(format) {
    const formats = {
        mp3: "audio-24khz-48kbitrate-mono-mp3",
        opus: "audio-24khz-48kbitrate-mono-opus",
        wav: "riff-24khz-16bit-mono-pcm"
    };
    if (!format) return DEFAULT_OUTPUT_FORMAT;
    return formats[String(format).toLowerCase()] || String(format);
}

function getContentType(outputFormat) {
    if (outputFormat.includes("opus")) return "audio/opus";
    if (outputFormat.includes("pcm") || outputFormat.includes("wav")) return "audio/wav";
    return "audio/mpeg";
}

async function handleFileUpload(request) {
    const formData = await request.formData();
    const file = formData.get("file");

    if (!file) {
        return jsonError("Missing file", "invalid_request_error", "file", "missing_file", 400);
    }
    if (!file.type.includes("text/") && !file.name.toLowerCase().endsWith(".txt")) {
        return jsonError("Only .txt files are supported", "invalid_request_error", "file", "invalid_file_type", 400);
    }
    if (file.size > 500 * 1024) {
        return jsonError("File size exceeds 500KB limit", "invalid_request_error", "file", "file_too_large", 400);
    }

    const text = await file.text();
    if (!text.trim()) {
        return jsonError("File content is empty", "invalid_request_error", "file", "empty_file", 400);
    }
    if (text.length > 10000) {
        return jsonError("Text exceeds 10000 characters limit", "invalid_request_error", "file", "text_too_long", 400);
    }

    const voice = formData.get("voice") || DEFAULT_VOICE;
    const speed = formData.get("speed") || 1.0;
    const volume = formData.get("volume") || 0;
    const pitch = formData.get("pitch") || 0;
    const style = formData.get("style") || "general";
    const outputFormat = resolveOutputFormat(formData.get("response_format"));

    return await synthesizeSpeech(text, voice, speed, pitch, volume, style, outputFormat);
}

async function synthesizeSpeech(input, voice, speed, pitch, volume, style, outputFormat) {
    const parsedSpeed = Number.isFinite(parseFloat(speed)) ? parseFloat(speed) : 1.0;
    const parsedVolume = Number.isFinite(parseFloat(volume)) ? parseFloat(volume) : 0;
    const parsedPitch = Number.isFinite(parseInt(String(pitch), 10)) ? parseInt(String(pitch), 10) : 0;

    const rate = parseInt(String((parsedSpeed - 1.0) * 100), 10);
    const numVolume = parseInt(String(parsedVolume * 100), 10);

    return await getVoice(
        input,
        voice,
        rate >= 0 ? `+${rate}%` : `${rate}%`,
        parsedPitch >= 0 ? `+${parsedPitch}Hz` : `${parsedPitch}Hz`,
        numVolume >= 0 ? `+${numVolume}%` : `${numVolume}%`,
        style,
        outputFormat
    );
}

async function getVoice(
    text,
    voiceName = DEFAULT_VOICE,
    rate = "+0%",
    pitch = "+0Hz",
    volume = "+0%",
    style = "general",
    outputFormat = DEFAULT_OUTPUT_FORMAT
) {
    const cleanText = String(text || "").trim();
    if (!cleanText) {
        return jsonError("Input text is empty", "invalid_request_error", "input", "empty_input", 400);
    }

    const contentType = getContentType(outputFormat);

    if (cleanText.length <= 1500) {
        const audioBlob = await getAudioChunk(cleanText, voiceName, rate, pitch, volume, style, outputFormat);
        return new Response(audioBlob, {
            headers: { "Content-Type": contentType, ...makeCORSHeaders() }
        });
    }

    const chunks = splitText(cleanText, 1500);
    if (chunks.length > 40) {
        return jsonError(
            `Text too long (${chunks.length} chunks, max 40)`,
            "invalid_request_error",
            "input",
            "text_too_long",
            400
        );
    }

    const audioChunks = await processBatchedAudioChunks(
        chunks,
        voiceName,
        rate,
        pitch,
        volume,
        style,
        outputFormat,
        3,
        800
    );

    const concatenatedAudio = new Blob(audioChunks, { type: contentType });
    return new Response(concatenatedAudio, {
        headers: { "Content-Type": contentType, ...makeCORSHeaders() }
    });
}

// 保留原句标点并兼容中英文断句的长文本分块
function splitText(text, maxChunkSize = 1500) {
    const chunks = [];
    const sentences = text.match(/[^。！？.!?\n]+[。！？.!?\n]*/g) || [text];
    let currentChunk = "";

    for (const rawSentence of sentences) {
        const sentence = rawSentence.trim();
        if (!sentence) continue;

        if (sentence.length > maxChunkSize) {
            if (currentChunk) {
                chunks.push(currentChunk);
                currentChunk = "";
            }
            for (let i = 0; i < sentence.length; i += maxChunkSize) {
                chunks.push(sentence.slice(i, i + maxChunkSize));
            }
        } else if (currentChunk.length + sentence.length > maxChunkSize) {
            if (currentChunk) chunks.push(currentChunk);
            currentChunk = sentence;
        } else {
            currentChunk += sentence;
        }
    }

    if (currentChunk) chunks.push(currentChunk);
    return chunks;
}

async function processBatchedAudioChunks(chunks, voiceName, rate, pitch, volume, style, outputFormat, batchSize = 3, delayMs = 800) {
    const audioChunks = [];

    for (let i = 0; i < chunks.length; i += batchSize) {
        const batch = chunks.slice(i, i + batchSize);
        const batchResults = await Promise.all(
            batch.map(async (chunk, index) => {
                if (index > 0) await delay(index * 200);
                return await getAudioChunk(chunk, voiceName, rate, pitch, volume, style, outputFormat);
            })
        );
        audioChunks.push(...batchResults);

        if (i + batchSize < chunks.length) {
            await delay(delayMs);
        }
    }

    return audioChunks;
}

async function getAudioChunk(
    text,
    voiceName,
    rate,
    pitch,
    volume,
    style,
    outputFormat = DEFAULT_OUTPUT_FORMAT,
    maxRetries = 3
) {
    const retryDelay = 500;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            const endpoint = await getEndpoint();
            const url = `https://${endpoint.r}.tts.speech.microsoft.com/cognitiveservices/v1`;

            let slien = 0;
            let content = text;
            const match = content.match(/\[(\d+)\]\s*?$/);
            if (match) {
                slien = parseInt(match[1], 10);
                content = content.replace(match[0], "");
            }

            if (!content.trim()) throw new Error("Text chunk is empty");
            if (content.length > 2000) throw new Error(`Text chunk too long: ${content.length}`);

            const response = await fetch(url, {
                method: "POST",
                headers: {
                    "Authorization": endpoint.t,
                    "Content-Type": "application/ssml+xml",
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 Edg/127.0.0.0",
                    "X-Microsoft-OutputFormat": outputFormat
                },
                body: getSsml(content, voiceName, rate, pitch, volume, style, slien)
            });

            if (!response.ok) {
                const errorText = await response.text();
                if ((response.status === 429 || response.status >= 500) && attempt < maxRetries) {
                    await delay(retryDelay * (attempt + 1));
                    continue;
                }
                throw new Error(`TTS upstream error (${response.status}): ${errorText}`);
            }

            return await response.blob();
        } catch (error) {
            if (attempt < maxRetries && (error.message.includes("fetch") || error.message.includes("network"))) {
                await delay(retryDelay * (attempt + 1));
                continue;
            }
            if (attempt === maxRetries) {
                throw new Error(`Audio synthesis failed after ${maxRetries} retries: ${error.message}`);
            }
            throw error;
        }
    }
}

function escapeXmlText(text) {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function getSsml(text, voiceName, rate, pitch, volume, style, slien = 0) {
    const escapedText = escapeXmlText(text);
    const slienStr = slien > 0 ? `<break time="${slien}ms" />` : "";
    const langMatch = String(voiceName).match(/^[a-z]{2,3}-[A-Z]{2}/);
    const xmlLang = langMatch ? langMatch[0] : "zh-CN";

    return `<speak xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" version="1.0" xml:lang="${xmlLang}">
        <voice name="${voiceName}">
            <mstts:express-as style="${style}" styledegree="2.0" role="default">
                <prosody rate="${rate}" pitch="${pitch}" volume="${volume}">${escapedText}</prosody>
            </mstts:express-as>
            ${slienStr}
        </voice>
    </speak>`;
}

async function getEndpoint() {
    const now = Date.now() / 1000;
    if (tokenInfo.token && tokenInfo.expiredAt && now < tokenInfo.expiredAt - TOKEN_REFRESH_BEFORE_EXPIRY) {
        return tokenInfo.endpoint;
    }

    const endpointUrl = "https://dev.microsofttranslator.com/apps/endpoint?api-version=1.0";
    const clientId = crypto.randomUUID().replace(/-/g, "");

    try {
        const response = await fetch(endpointUrl, {
            method: "POST",
            headers: {
                "Accept-Language": "zh-Hans",
                "X-ClientVersion": "4.0.530a 5fe1dc6c",
                "X-UserId": "0f04d16a175c411e",
                "X-HomeGeographicRegion": "zh-Hans-CN",
                "X-ClientTraceId": clientId,
                "X-MT-Signature": await sign(endpointUrl),
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 Edg/127.0.0.0",
                "Content-Type": "application/json; charset=utf-8",
                "Content-Length": "0",
                "Accept-Encoding": "gzip"
            }
        });

        if (!response.ok) {
            throw new Error(`Failed to fetch endpoint: ${response.status}`);
        }

        const data = await response.json();
        const decodedJwt = JSON.parse(atob(data.t.split(".")[1]));

        tokenInfo = {
            endpoint: data,
            token: data.t,
            expiredAt: decodedJwt.exp
        };

        return data;
    } catch (error) {
        console.error("Failed to fetch endpoint:", error);
        if (tokenInfo.token) return tokenInfo.endpoint;
        throw error;
    }
}

async function sign(urlStr) {
    const url = urlStr.split("://")[1];
    const encodedUrl = encodeURIComponent(url);
    const uuidStr = crypto.randomUUID().replace(/-/g, "");
    const formattedDate = (new Date().toUTCString().replace(/GMT/, "").trim() + " GMT").toLowerCase();
    const bytesToSign = `MSTranslatorAndroidApp${encodedUrl}${formattedDate}${uuidStr}`.toLowerCase();
    const keyBytes = base64ToBytes("oik6PdDdMnOXemTbwvMn9de/h9lFnfBaCWbGMMZqqoSaQaqUOqjVGm5NqsmjcBI1x+sS9ugjB55HEJWRiFXYFw==");
    const signData = await hmacSha256(keyBytes, bytesToSign);
    const signBase64 = bytesToBase64(signData);
    return `MSTranslatorAndroidApp::${signBase64}::${formattedDate}::${uuidStr}`;
}

async function hmacSha256(key, data) {
    const cryptoKey = await crypto.subtle.importKey(
        "raw",
        key,
        { name: "HMAC", hash: { name: "SHA-256" } },
        false,
        ["sign"]
    );
    const signature = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
    return new Uint8Array(signature);
}

function base64ToBytes(base64) {
    const binaryString = atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
}

function bytesToBase64(bytes) {
    return btoa(String.fromCharCode.apply(null, bytes));
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function makeCORSHeaders() {
    return {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,HEAD,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, x-api-key",
        "Access-Control-Max-Age": "86400"
    };
}

function handleOptions(request) {
    return new Response(null, {
        status: 204,
        headers: {
            ...makeCORSHeaders(),
            "Access-Control-Allow-Headers":
                request.headers.get("Access-Control-Request-Headers") || "Authorization, Content-Type, x-api-key"
        }
    });
}

function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json", ...makeCORSHeaders() }
    });
}

function jsonError(message, type, param, code, status = 500) {
    return jsonResponse({ error: { message, type, param, code } }, status);
}
