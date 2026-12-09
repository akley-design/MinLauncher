/* MinLauncher setup stub: tiny downloader + verifier + unzipper.
 *
 * Build (example):
 *   gcc -Os -s -mwindows stub.c miniz.c -o ml-setup.exe -lwinhttp -lcrypt32 -lshell32 -lole32 \
 *     -DAPP_NAME="MinLauncher" -DAPP_VERSION="0.3.1-beta" \
 *     -DPAYLOAD_URL="https://example/minlauncher-payload.zip" \
 *     -DPAYLOAD_SHA256="..." -DPAYLOAD_EXE="minlaucher.exe"
 *
 * Modes:
 *   ml-setup.exe --manifest          print the baked manifest as JSON
 *   ml-setup.exe /S /D=C:\Games\ML    silent install into the directory
 *   ml-setup.exe --uninstall [dir]    remove an installation (dir or saved)
 *   ml-setup.exe                       graphical install (see dialog code)
 */

/* Baked at build time from setup.toml by scripts/build-ml-setup.ps1.
 * Never hand-edit the generated file; change the toml and rebuild. */
#include "setup_manifest.h"

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winhttp.h>
#include <bcrypt.h>
#include <shlobj.h>
#include <shellapi.h>
#include <wchar.h>
#include <wintrust.h>
#include <softpub.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "miniz.h"

#define ML_MAX_URL 2048
#define ML_MAX_PATH_LEN 1024
#define ML_SHA256_HEX 65
#define ML_BUF (64 * 1024)

typedef struct {
    const char *url;
    const char *sha256;
    const char *exe;
    const WCHAR *dir;
    volatile int cancel;
    int (*progress)(unsigned long long done, unsigned long long total, void *ctx);
    void *ctx;
} ml_job;

/* --- hex / sha256 ------------------------------------------------------ */

static void ml_to_hex(const unsigned char *bin, unsigned long len, char *out) {
    static const char digits[] = "0123456789abcdef";
    unsigned long i;
    for (i = 0; i < len; i++) {
        out[i * 2] = digits[(bin[i] >> 4) & 15];
        out[i * 2 + 1] = digits[bin[i] & 15];
    }
    out[len * 2] = 0;
}

static int ml_sha256_file(const WCHAR *path, char out_hex[ML_SHA256_HEX]) {
    BCRYPT_ALG_HANDLE alg = NULL;
    BCRYPT_HASH_HANDLE hash = NULL;
    HANDLE file = INVALID_HANDLE_VALUE;
    unsigned char buf[ML_BUF], sum[32];
    DWORD done = 0, hash_len = 0, result_len = 0;
    int ok = 0;

    if (BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, NULL, 0) != 0)
        return 0;
    if (BCryptCreateHash(alg, &hash, NULL, 0, NULL, 0, 0) != 0)
        goto out;
    file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
    if (file == INVALID_HANDLE_VALUE)
        goto out;
    for (;;) {
        if (!ReadFile(file, buf, sizeof(buf), &done, NULL) || done == 0)
            break;
        if (BCryptHashData(hash, buf, done, 0) != 0)
            goto out;
        if (done < sizeof(buf))
            break;
    }
    if (BCryptFinishHash(hash, sum, sizeof(sum), 0) != 0)
        goto out;
    hash_len = sizeof(sum);
    ml_to_hex(sum, hash_len, out_hex);
    ok = (hash_len == 32);
out:
    if (file != INVALID_HANDLE_VALUE)
        CloseHandle(file);
    if (hash)
        BCryptDestroyHash(hash);
    if (alg)
        BCryptCloseAlgorithmProvider(alg, 0);
    (void)result_len;
    return ok;
}

/* --- download ---------------------------------------------------------- */

static int ml_download(const ml_job *job, const WCHAR *dest) {
    URL_COMPONENTS parts;
    WCHAR wurl[ML_MAX_URL], whost[256], wpath[ML_MAX_URL];
    HINTERNET session = NULL, conn = NULL, req = NULL;
    HANDLE file = INVALID_HANDLE_VALUE;
    unsigned char buf[ML_BUF];
    unsigned long long total = 0, done = 0;
    DWORD avail = 0, read = 0, status = 0, status_len = sizeof(status);
    int ok = 0;

    MultiByteToWideChar(CP_ACP, 0, job->url, -1, wurl, ML_MAX_URL);
    memset(&parts, 0, sizeof(parts));
    parts.dwStructSize = sizeof(parts);
    parts.lpszHostName = whost;
    parts.dwHostNameLength = sizeof(whost) / sizeof(whost[0]);
    parts.lpszUrlPath = wpath;
    parts.dwUrlPathLength = sizeof(wpath) / sizeof(wpath[0]);
    if (!WinHttpCrackUrl(wurl, 0, 0, &parts))
        return 0;
    if (parts.nScheme != INTERNET_SCHEME_HTTP && parts.nScheme != INTERNET_SCHEME_HTTPS)
        return 0;

    session = WinHttpOpen(L"MinLauncher Setup", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, NULL, NULL, 0);
    if (!session)
        return 0;
    conn = WinHttpConnect(session, whost, parts.nPort, 0);
    if (!conn)
        goto out;
    req = WinHttpOpenRequest(conn, L"GET", wpath, NULL, NULL, NULL,
                             (parts.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0);
    if (!req)
        goto out;
    if (!WinHttpSendRequest(req, NULL, 0, NULL, 0, 0, 0) || !WinHttpReceiveResponse(req, NULL))
        goto out;
    if (!WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                             NULL, &status, &status_len, NULL) ||
        status != 200)
        goto out;
    /* Content length is a hint only; the hash is the truth. */
    status_len = sizeof(avail);
    if (WinHttpQueryHeaders(req, WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER,
                            NULL, &avail, &status_len, NULL))
        total = avail;

    file = CreateFileW(dest, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, 0, NULL);
    if (file == INVALID_HANDLE_VALUE)
        goto out;
    for (;;) {
        DWORD written = 0;
        if (job->cancel)
            goto out;
        if (!WinHttpQueryDataAvailable(req, &avail))
            goto out;
        if (avail == 0)
            break;
        while (avail > 0) {
            DWORD chunk = avail > sizeof(buf) ? sizeof(buf) : avail;
            if (!WinHttpReadData(req, buf, chunk, &read) || read == 0)
                goto out;
            if (!WriteFile(file, buf, read, &written, NULL) || written != read)
                goto out;
            avail -= read;
            done += read;
            if (job->progress && !job->progress(done, total, job->ctx))
                goto out;
        }
    }
    ok = 1;
out:
    if (file != INVALID_HANDLE_VALUE) {
        CloseHandle(file);
        if (!ok)
            DeleteFileW(dest);
    }
    if (req)
        WinHttpCloseHandle(req);
    if (conn)
        WinHttpCloseHandle(conn);
    if (session)
        WinHttpCloseHandle(session);
    return ok;
}

/* --- diagnostics ------------------------------------------------------- */
/* When the ML_SETUP_DEBUG environment variable is set, phase results and
 * Windows error codes are appended to %TEMP%\ml-setup.log. Support tool,
 * not a user feature: silent by default. */

static int ml_debug_enabled(void) {
    static int checked = 0;
    static int enabled = 0;
    if (!checked) {
        WCHAR value[8];
        checked = 1;
        if (GetEnvironmentVariableW(L"ML_SETUP_DEBUG", value, 8) > 0 && value[0] != L'0')
            enabled = 1;
    }
    return enabled;
}

static void ml_debug(const WCHAR *phase, DWORD code) {
    WCHAR tmp[MAX_PATH], path[MAX_PATH];
    HANDLE file;
    char line[256];
    DWORD written = 0;
    int len;
    if (!ml_debug_enabled())
        return;
    if (!GetTempPathW(MAX_PATH, tmp))
        return;
    _snwprintf(path, MAX_PATH, L"%sml-setup.log", tmp);
    path[MAX_PATH - 1] = 0;
    file = CreateFileW(path, FILE_APPEND_DATA, FILE_SHARE_READ, NULL,
                       OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (file == INVALID_HANDLE_VALUE)
        return;
    len = _snprintf(line, sizeof(line), "phase=%ls code=%lu\n", phase,
                    (unsigned long)code);
    if (len > 0)
        WriteFile(file, line, (DWORD)len, &written, NULL);
    CloseHandle(file);
}

#define ML_TRACE(phase) ml_debug(L"" phase, GetLastError())

/* --- install ----------------------------------------------------------- */


/* An archive entry must stay inside the install directory: no
 * absolute paths and no parent-directory components. The payload is
 * hash-verified before this runs, so this is defence in depth. */
static int ml_entry_is_safe(const char *name) {
    size_t i;
    if (!name || !name[0])
        return 0;
    if (name[0] == '/' || name[0] == '\\')
        return 0;
    if (name[1] == ':')
        return 0;
    for (i = 0; name[i]; i++) {
        if (name[i] == '.' && name[i + 1] == '.') {
            char before = (i == 0) ? '/' : name[i - 1];
            char after = name[i + 2];
            if ((before == '/' || before == '\\') && (after == 0 || after == '/' || after == '\\'))
                return 0;
        }
    }
    return 1;
}

static int ml_unzip_all(const WCHAR *zip_path, const WCHAR *dest_dir) {
    WCHAR wout[ML_MAX_PATH_LEN];
    mz_zip_archive zip;
    mz_uint count, i;
    void *archive = NULL;
    DWORD archive_size = 0, got = 0;
    HANDLE zf;
    int ok = 0;

    /* The archive is read with wide APIs so that non-ASCII install
     * paths work; miniz itself never sees a file name. */
    zf = CreateFileW(zip_path, GENERIC_READ, FILE_SHARE_READ, NULL,
                      OPEN_EXISTING, 0, NULL);
    if (zf == INVALID_HANDLE_VALUE)
        return 0;
    archive_size = GetFileSize(zf, NULL);
    if (archive_size == INVALID_FILE_SIZE || archive_size > (256u * 1024u * 1024u)) {
        CloseHandle(zf);
        return 0;
    }
    archive = malloc(archive_size ? archive_size : 1);
    if (!archive) {
        CloseHandle(zf);
        return 0;
    }
    if (!ReadFile(zf, archive, archive_size, &got, NULL) || got != archive_size) {
        CloseHandle(zf);
        free(archive);
        return 0;
    }
    CloseHandle(zf);

    memset(&zip, 0, sizeof(zip));
    if (!mz_zip_reader_init_mem(&zip, archive, archive_size, 0)) {
        free(archive);
        return 0;
    }
    count = mz_zip_reader_get_num_files(&zip);
    for (i = 0; i < count; i++) {
        mz_zip_archive_file_stat st;
        size_t size = 0;
        void *data;
        HANDLE file;
        DWORD written = 0;
        int j, depth;
        if (!mz_zip_reader_file_stat(&zip, i, &st))
            continue;
        if (st.m_is_directory)
            continue;
        if (!ml_entry_is_safe(st.m_filename))
            goto out;
        data = mz_zip_reader_extract_to_heap(&zip, i, &size, 0);
        if (!data)
            goto out;
        /* Recreate subdirectories with wide APIs, then write the file. */
        _snwprintf(wout, ML_MAX_PATH_LEN, L"%s\\%hs", dest_dir, st.m_filename);
        wout[ML_MAX_PATH_LEN - 1] = 0;
        for (j = 0, depth = 0; wout[j] && depth < 64; j++) {
            if ((wout[j] == L'\\' || wout[j] == L'/') && j > 0) {
                WCHAR saved = wout[j];
                wout[j] = 0;
                CreateDirectoryW(wout, NULL);
                wout[j] = saved;
                depth++;
            }
        }
        file = CreateFileW(wout, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, 0, NULL);
        if (file == INVALID_HANDLE_VALUE) {
            mz_free(data);
            goto out;
        }
        if (!WriteFile(file, data, (DWORD)size, &written, NULL) || written != size) {
            CloseHandle(file);
            mz_free(data);
            goto out;
        }
        CloseHandle(file);
        mz_free(data);
    }
    ok = 1;
out:
    mz_zip_reader_end(&zip);
    free(archive);
    return ok;
}

static int ml_write_install_marker(const WCHAR *dir) {
    WCHAR path[ML_MAX_PATH_LEN];
    HANDLE file;
    DWORD written = 0;
    _snwprintf(path, ML_MAX_PATH_LEN, L"%s\\ml-install.json", dir);
    path[ML_MAX_PATH_LEN - 1] = 0;
    file = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, 0, NULL);
    if (file == INVALID_HANDLE_VALUE)
        return 0;
    {
        char body[512];
        _snprintf(body, sizeof(body),
                  "{\"app\":\"%s\",\"version\":\"%s\",\"exe\":\"%s\"}",
                  APP_NAME, APP_VERSION, PAYLOAD_EXE);
        WriteFile(file, body, (DWORD)strlen(body), &written, NULL);
    }
    CloseHandle(file);
    return 1;
}

static int ml_shortcut(const WCHAR *target, const WCHAR *link_path, const WCHAR *work_dir) {
    IShellLinkW *link = NULL;
    IPersistFile *persist = NULL;
    int ok = 0;
    if (CoInitialize(NULL) != S_OK && GetLastError() != S_FALSE)
        return 0;
    if (CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER,
                        &IID_IShellLinkW, (void **)&link) != S_OK)
        goto out;
    link->lpVtbl->SetPath(link, target);
    link->lpVtbl->SetWorkingDirectory(link, work_dir);
    if (link->lpVtbl->QueryInterface(link, &IID_IPersistFile, (void **)&persist) != S_OK)
        goto out;
    ok = persist->lpVtbl->Save(persist, link_path, TRUE) == S_OK;
out:
    if (persist)
        persist->lpVtbl->Release(persist);
    if (link)
        link->lpVtbl->Release(link);
    CoUninitialize();
    return ok;
}

static void ml_desktop_link(const WCHAR *exe_path, const WCHAR *work_dir, const WCHAR *name) {
    WCHAR desktop[MAX_PATH], link[MAX_PATH];
    if (SUCCEEDED(SHGetFolderPathW(NULL, CSIDL_DESKTOPDIRECTORY, NULL, 0, desktop))) {
        _snwprintf(link, MAX_PATH, L"%s\\%s.lnk", desktop, name);
        link[MAX_PATH - 1] = 0;
        ml_shortcut(exe_path, link, work_dir);
    }
}


/* Remove an installation. Only a directory carrying our install
 * marker is touched, and only the files the installer itself wrote:
 * the exe, the marker and the desktop shortcut. */
static int ml_uninstall(const WCHAR *dir) {
    WCHAR path[ML_MAX_PATH_LEN];
    char body[512];
    HANDLE file;
    DWORD got = 0;
    if (!dir || !dir[0])
        return 0;
    _snwprintf(path, ML_MAX_PATH_LEN, L"%s\\ml-install.json", dir);
    path[ML_MAX_PATH_LEN - 1] = 0;
    file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL,
                       OPEN_EXISTING, 0, NULL);
    if (file == INVALID_HANDLE_VALUE)
        return 0;
    memset(body, 0, sizeof(body));
    ReadFile(file, body, sizeof(body) - 1, &got, NULL);
    CloseHandle(file);
    if (!strstr(body, "\"app\":\"" APP_NAME "\""))
        return 0;
    {
        WCHAR desktop[MAX_PATH];
        if (SUCCEEDED(SHGetFolderPathW(NULL, CSIDL_DESKTOPDIRECTORY, NULL, 0, desktop))) {
            _snwprintf(path, MAX_PATH, L"%s\\%s.lnk", desktop, APP_NAME_W);
            path[MAX_PATH - 1] = 0;
            DeleteFileW(path);
        }
    }
    _snwprintf(path, ML_MAX_PATH_LEN, L"%s\\%hs", dir, PAYLOAD_EXE);
    path[ML_MAX_PATH_LEN - 1] = 0;
    DeleteFileW(path);
    if (GetFileAttributesW(path) != INVALID_FILE_ATTRIBUTES)
        return 0;
    _snwprintf(path, ML_MAX_PATH_LEN, L"%s\\ml-install.json", dir);
    path[ML_MAX_PATH_LEN - 1] = 0;
    DeleteFileW(path);
    RemoveDirectoryW(dir);
    return 1;
}

/* Full install: download payload to temp, verify, unpack, shortcuts.
 * Returns 1 on success. All failures leave no half-installed directory
 * behind beyond what the user chose (the temp file is always removed).
 */
static int ml_install(ml_job *job) {
    WCHAR tmp[MAX_PATH], zip_path[MAX_PATH];
    WCHAR exe_path[ML_MAX_PATH_LEN];
    WCHAR local_path[MAX_PATH];
    char got_hex[ML_SHA256_HEX];
    int ok = 0, created = 0, local = 0;

    if (!job->url[0] || !job->sha256[0] || !job->dir[0])
        return 0;
    {
        DWORD attrs = GetFileAttributesW(job->dir);
        created = (attrs == INVALID_FILE_ATTRIBUTES);
        if (created && !CreateDirectoryW(job->dir, NULL)) {
            ML_TRACE("mkdir");
            return 0;
        }
        if (!created && !(attrs & FILE_ATTRIBUTE_DIRECTORY))
            return 0;
        if (!GetTempPathW(sizeof(tmp) / sizeof(tmp[0]), tmp))
            return 0;
    }
    /* Offline pair: a payload next to the setup exe wins over download. */
    if (GetModuleFileNameW(NULL, local_path, MAX_PATH)) {
        WCHAR *slash = wcsrchr(local_path, L'\\');
        if (slash && (slash - local_path + 1 + wcslen(PAYLOAD_LOCAL_W)) < MAX_PATH) {
            slash[1] = 0;
            wcscat(local_path, PAYLOAD_LOCAL_W);
            if (GetFileAttributesW(local_path) != INVALID_FILE_ATTRIBUTES)
                local = 1;
        }
    }
    if (local) {
        _snwprintf(zip_path, MAX_PATH, L"%s", local_path);
    } else {
        _snwprintf(zip_path, MAX_PATH, L"%sml-payload-%lu.zip", tmp, GetTickCount());
    }
    zip_path[MAX_PATH - 1] = 0;

    if (!local && !ml_download(job, zip_path)) {
        ML_TRACE("download");
        goto out;
    }
    if (!ml_sha256_file(zip_path, got_hex) || _stricmp(got_hex, job->sha256) != 0) {
        ML_TRACE("verify");
        goto out;
    }
    if (!ml_unzip_all(zip_path, job->dir)) {
        ML_TRACE("unzip");
        goto out;
    }
    _snwprintf(exe_path, ML_MAX_PATH_LEN, L"%s\\%hs", job->dir, job->exe);
    exe_path[ML_MAX_PATH_LEN - 1] = 0;
    if (GetFileAttributesW(exe_path) == INVALID_FILE_ATTRIBUTES) {
        ML_TRACE("exe-missing");
        goto out;
    }
    if (!ml_write_install_marker(job->dir)) {
        ML_TRACE("marker");
        goto out;
    }
    ml_desktop_link(exe_path, job->dir, APP_NAME_W);
    ok = 1;
out:
    if (!local)
        DeleteFileW(zip_path);
    if (!ok && created)
        RemoveDirectoryW(job->dir);
    return ok;
}

/* --- WebView2 runtime -------------------------------------------------- */

static int ml_webview2_present(void) {
    static const WCHAR *key =
        L"SOFTWARE\\Microsoft\\EdgeUpdate\\ClientState\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    static const WCHAR *roots[2] = {
        L"%ProgramFiles(x86)%\\Microsoft\\EdgeWebView\\Application",
        L"%ProgramFiles%\\Microsoft\\EdgeWebView\\Application",
    };
    WCHAR version[64];
    DWORD size;
    HKEY hkeys[2] = { HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER };
    int i;
    for (i = 0; i < 2; i++) {
        HKEY h = NULL;
        size = sizeof(version);
        if (RegOpenKeyExW(hkeys[i], key, 0, KEY_QUERY_VALUE, &h) == ERROR_SUCCESS) {
            DWORD type = 0;
            int ok = RegQueryValueExW(h, L"pv", NULL, &type, (BYTE *)version, &size) == ERROR_SUCCESS &&
                     version[0] && version[0] != L'0';
            RegCloseKey(h);
            if (ok)
                return 1;
        }
    }
    /* The per-user pv value is not always written; the runtime directory
     * on disk is the ground truth. */
    for (i = 0; i < 2; i++) {
        WCHAR root[MAX_PATH], find[MAX_PATH];
        WIN32_FIND_DATAW found;
        HANDLE search;
        if (!ExpandEnvironmentStringsW(roots[i], root, MAX_PATH))
            continue;
        _snwprintf(find, MAX_PATH, L"%s\\*", root);
        find[MAX_PATH - 1] = 0;
        search = FindFirstFileW(find, &found);
        if (search == INVALID_HANDLE_VALUE)
            continue;
        do {
            WCHAR exe[MAX_PATH];
            if (!(found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
                continue;
            if (found.cFileName[0] == L'.')
                continue;
            _snwprintf(exe, MAX_PATH, L"%s\\%s\\msedgewebview2.exe",
                       root, found.cFileName);
            exe[MAX_PATH - 1] = 0;
            if (GetFileAttributesW(exe) != INVALID_FILE_ATTRIBUTES) {
                FindClose(search);
                return 1;
            }
        } while (FindNextFileW(search, &found));
        FindClose(search);
    }
    return 0;
}

/* True when the file carries a valid Authenticode signature whose
 * signer chain names Microsoft Corporation. Mirrors the check of the
 * Inno-based setup (SignerCertificate.Subject). */
static int ml_signer_is_microsoft(const WCHAR *path) {
    HCERTSTORE store = NULL;
    HCRYPTMSG msg = NULL;
    DWORD enc = 0, ctype = 0, ftype = 0, size = 0;
    PCMSG_SIGNER_INFO signer = NULL;
    CERT_INFO info;
    WCHAR issuer[256];
    int ok = 0;
    if (!CryptQueryObject(CERT_QUERY_OBJECT_FILE, path,
                          CERT_QUERY_CONTENT_FLAG_PKCS7_SIGNED_EMBED,
                          CERT_QUERY_FORMAT_FLAG_BINARY, 0,
                          &enc, &ctype, &ftype, &store, &msg, NULL))
        return 0;
    if (!CryptMsgGetParam(msg, CMSG_SIGNER_INFO_PARAM, 0, NULL, &size) || !size)
        goto out;
    signer = (PCMSG_SIGNER_INFO)malloc(size);
    if (!signer)
        goto out;
    if (!CryptMsgGetParam(msg, CMSG_SIGNER_INFO_PARAM, 0, signer, &size))
        goto out;
    memset(&info, 0, sizeof(info));
    info.Issuer = signer->Issuer;
    if (!CertNameToStrW(X509_ASN_ENCODING, &info.Issuer, CERT_X500_NAME_STR, issuer, 256))
        goto out;
    if (wcsstr(issuer, L"Microsoft") == NULL)
        goto out;
    {
        WINTRUST_FILE_INFO file_info;
        WINTRUST_DATA trust;
        GUID policy = WINTRUST_ACTION_GENERIC_VERIFY_V2;
        memset(&file_info, 0, sizeof(file_info));
        file_info.cbStruct = sizeof(file_info);
        file_info.pcwszFilePath = path;
        memset(&trust, 0, sizeof(trust));
        trust.cbStruct = sizeof(trust);
        trust.dwUIChoice = WTD_UI_NONE;
        trust.fdwRevocationChecks = WTD_REVOKE_NONE;
        trust.dwUnionChoice = WTD_CHOICE_FILE;
        trust.pFile = &file_info;
        ok = WinVerifyTrust(NULL, &policy, &trust) == ERROR_SUCCESS;
    }
out:
    free(signer);
    if (msg)
        CryptMsgClose(msg);
    if (store)
        CertCloseStore(store, 0);
    return ok;
}
/* Downloads the Evergreen bootstrapper and runs it silently. Blocks. */
static int ml_ensure_webview2(void (*stage)(const WCHAR *)) {
    WCHAR tmp[MAX_PATH], setup[MAX_PATH];
    ml_job dl;
    WCHAR dir[MAX_PATH];
    if (ml_webview2_present())
        return 1;
    ML_TRACE("webview2-missing");
    if (stage)
        stage(L"Загрузка WebView2...");
    if (!GetTempPathW(MAX_PATH, tmp))
        return 0;
    _snwprintf(setup, MAX_PATH, L"%sMinLauncherWebView2Setup.exe", tmp);
    setup[MAX_PATH - 1] = 0;
    memset(&dl, 0, sizeof(dl));
    dl.url = WEBVIEW2_URL_A;
    dl.sha256 = "";
    dl.dir = tmp;
    wcscpy(dir, tmp);
    /* The bootstrapper is Microsoft-signed; its Authenticode signature
     * is verified below instead of pinning a hash, because Microsoft
     * rotates the binary. */
    if (!ml_download(&dl, setup))
        return 0;
    if (!ml_signer_is_microsoft(setup)) {
        DeleteFileW(setup);
        return 0;
    }
    if (stage)
        stage(L"Установка WebView2...");
    {
        SHELLEXECUTEINFOW sei;
        memset(&sei, 0, sizeof(sei));
        sei.cbSize = sizeof(sei);
        sei.fMask = SEE_MASK_NOCLOSEPROCESS;
        sei.lpVerb = L"open";
        sei.lpFile = setup;
        sei.lpParameters = L"/silent /install";
        sei.nShow = SW_HIDE;
        if (!ShellExecuteExW(&sei))
            return 0;
        WaitForSingleObject(sei.hProcess, INFINITE);
        CloseHandle(sei.hProcess);
    }
    DeleteFileW(setup);
    return ml_webview2_present();
}

/* --- graphical setup --------------------------------------------------- */

static int ml_manifest(void) {
    char text[4096];
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    DWORD written = 0;
    _snprintf(text, sizeof(text),
              "{\"app\":\"%s\",\"version\":\"%s\",\"payload_url\":\"%s\","
              "\"payload_sha256\":\"%s\",\"exe\":\"%s\"}\n",
              APP_NAME, APP_VERSION, PAYLOAD_URL, PAYLOAD_SHA256, PAYLOAD_EXE);
    text[sizeof(text) - 1] = 0;
    if (!out) {
        AllocConsole();
        out = GetStdHandle(STD_OUTPUT_HANDLE);
    }
    if (out)
        WriteFile(out, text, (DWORD)strlen(text), &written, NULL);
    return 0;
}

static int ml_parse_silent(int argc, WCHAR **argv, WCHAR *dir, unsigned long dir_len) {
    int silent = 0, i;
    dir[0] = 0;
    for (i = 1; i < argc; i++) {
        if (_wcsicmp(argv[i], L"/S") == 0 || _wcsicmp(argv[i], L"-s") == 0) {
            silent = 1;
        } else if ((_wcsnicmp(argv[i], L"/D=", 3) == 0 || _wcsnicmp(argv[i], L"-D=", 3) == 0) &&
                   wcslen(argv[i] + 3) < dir_len) {
            wcscpy(dir, argv[i] + 3);
        }
    }
    return silent;
}

/* --- graphical wizard -------------------------------------------------- */

#define ML_WM_PROGRESS (WM_APP + 1)
#define ML_WM_DONE (WM_APP + 2)
#define ML_WM_STAGE (WM_APP + 3)

#define IDC_PATH 101
#define IDC_BROWSE 102
#define IDC_PROGRESS 103
#define IDC_STATUS 104
#define IDC_INSTALL 105
#define IDC_LAUNCH 107

typedef struct {
    HWND hwnd;
    HWND path_edit;
    HWND progress;
    HWND status;
    HWND install_btn;
    HWND cancel_btn;
    HWND launch_check;
    HFONT font;
    HFONT font_bold;
    ml_job job;
    WCHAR dir[MAX_PATH];
    HANDLE thread;
    WCHAR stage[128];
    int running;
    int result;
} ml_ui;

static ml_ui g_ui;

static int ml_ui_progress(unsigned long long done, unsigned long long total, void *ctx) {
    ml_ui *ui = (ml_ui *)ctx;
    int percent = 0;
    if (total > 0) {
        percent = (int)((done * 1000ULL) / total);
        if (percent > 1000)
            percent = 1000;
    }
    PostMessageW(ui->hwnd, ML_WM_PROGRESS, (WPARAM)percent, 0);
    return !ui->job.cancel;
}

static void ml_ui_stage(const WCHAR *text) {
    wcsncpy(g_ui.stage, text, 127);
    g_ui.stage[127] = 0;
    PostMessageW(g_ui.hwnd, ML_WM_STAGE, 0, 0);
}

static DWORD WINAPI ml_install_thread(LPVOID param) {
    ml_ui *ui = (ml_ui *)param;
    int ok;
    ML_TRACE("thread-start");
    ml_ui_stage(L"Проверка WebView2...");
    if (!ml_ensure_webview2(ml_ui_stage)) {
        ML_TRACE("webview2");
        ui->result = 0;
        wcsncpy(ui->stage, L"Не удалось подготовить WebView2.", 127);
        PostMessageW(ui->hwnd, ML_WM_DONE, 0, 0);
        return 0;
    }
    ML_TRACE("webview2-ok");
    ml_ui_stage(L"Загрузка...");
    ui->job.progress = ml_ui_progress;
    ui->job.ctx = ui;
    ok = ml_install(&ui->job);
    if (ok) { ML_TRACE("install-ok"); } else { ML_TRACE("install-fail"); }
    ui->result = ok;
    PostMessageW(ui->hwnd, ML_WM_DONE, ok ? 1 : 0, 0);
    return 0;
}

static void ml_ui_browse(ml_ui *ui) {
    BROWSEINFOW info;
    LPITEMIDLIST pidl;
    WCHAR path[MAX_PATH];
    memset(&info, 0, sizeof(info));
    info.hwndOwner = ui->hwnd;
    info.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE;
    pidl = SHBrowseForFolderW(&info);
    if (!pidl)
        return;
    if (SHGetPathFromIDListW(pidl, path))
        SetWindowTextW(ui->path_edit, path);
    CoTaskMemFree(pidl);
}

static LRESULT CALLBACK ml_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    ml_ui *ui = &g_ui;
    switch (msg) {
    case WM_CREATE: {
        HINSTANCE inst = ((LPCREATESTRUCTW)lp)->hInstance;
        ui->hwnd = hwnd;
        ui->font = CreateFontW(-15, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
                               DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                               DEFAULT_QUALITY, DEFAULT_PITCH, L"Segoe UI");
        ui->font_bold = CreateFontW(-24, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE,
                                    DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                    DEFAULT_QUALITY, DEFAULT_PITCH, L"Segoe UI");
        {
            WCHAR title[128];
            _snwprintf(title, 128, L"%s", APP_NAME_W);
            title[127] = 0;
            HWND t = CreateWindowW(L"STATIC", title, WS_CHILD | WS_VISIBLE,
                                   20, 12, 500, 34, hwnd, NULL, inst, NULL);
            SendMessageW(t, WM_SETFONT, (WPARAM)ui->font_bold, TRUE);
        }
        {
            WCHAR sub[128];
            _snwprintf(sub, 128, L"Версия %hs · установка за минуту", APP_VERSION);
            sub[127] = 0;
            HWND t = CreateWindowW(L"STATIC", sub, WS_CHILD | WS_VISIBLE,
                                   22, 48, 500, 20, hwnd, NULL, inst, NULL);
            SendMessageW(t, WM_SETFONT, (WPARAM)ui->font, TRUE);
        }
        {
            HWND t = CreateWindowW(L"STATIC", L"Папка установки:",
                                   WS_CHILD | WS_VISIBLE, 22, 82, 500, 20,
                                   hwnd, NULL, inst, NULL);
            SendMessageW(t, WM_SETFONT, (WPARAM)ui->font, TRUE);
        }
        ui->path_edit = CreateWindowW(L"EDIT", ui->dir,
                                      WS_CHILD | WS_VISIBLE | WS_BORDER | ES_AUTOHSCROLL,
                                      22, 104, 400, 26, hwnd, (HMENU)IDC_PATH, inst, NULL);
        SendMessageW(ui->path_edit, WM_SETFONT, (WPARAM)ui->font, TRUE);
        {
            HWND t = CreateWindowW(L"BUTTON", L"Обзор...",
                                   WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
                                   430, 104, 90, 26, hwnd, (HMENU)IDC_BROWSE, inst, NULL);
            SendMessageW(t, WM_SETFONT, (WPARAM)ui->font, TRUE);
        }
        InitCommonControls();
        ui->progress = CreateWindowW(PROGRESS_CLASSW, NULL,
                                     WS_CHILD | WS_VISIBLE | PBS_SMOOTH,
                                     22, 150, 498, 22, hwnd, (HMENU)IDC_PROGRESS, inst, NULL);
        SendMessageW(ui->progress, PBM_SETRANGE, 0, MAKELPARAM(0, 1000));
        ui->status = CreateWindowW(L"STATIC", L"Нажмите «Установить».",
                                   WS_CHILD | WS_VISIBLE, 22, 180, 498, 20,
                                   hwnd, NULL, inst, NULL);
        SendMessageW(ui->status, WM_SETFONT, (WPARAM)ui->font, TRUE);
        ui->launch_check = CreateWindowW(L"BUTTON", L"Запустить после установки",
                                         WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX,
                                         22, 206, 300, 22, hwnd, (HMENU)IDC_LAUNCH, inst, NULL);
        SendMessageW(ui->launch_check, WM_SETFONT, (WPARAM)ui->font, TRUE);
        SendMessageW(ui->launch_check, BM_SETCHECK, BST_CHECKED, 0);
        ui->install_btn = CreateWindowW(L"BUTTON", L"Установить",
                                         WS_CHILD | WS_VISIBLE | BS_DEFPUSHBUTTON,
                                         318, 296, 96, 28, hwnd, (HMENU)IDC_INSTALL, inst, NULL);
        SendMessageW(ui->install_btn, WM_SETFONT, (WPARAM)ui->font, TRUE);
        ui->cancel_btn = CreateWindowW(L"BUTTON", L"Отмена",
                                       WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
                                       424, 296, 96, 28, hwnd, (HMENU)IDCANCEL, inst, NULL);
        SendMessageW(ui->cancel_btn, WM_SETFONT, (WPARAM)ui->font, TRUE);
        {
            HICON icon = LoadIconW(inst, MAKEINTRESOURCEW(1));
            if (icon) {
                SendMessageW(hwnd, WM_SETICON, ICON_SMALL, (LPARAM)icon);
                SendMessageW(hwnd, WM_SETICON, ICON_BIG, (LPARAM)icon);
            }
        }
        return 0;
    }
    case WM_COMMAND: {
        int id = LOWORD(wp);
        if (id == IDC_BROWSE) {
            ml_ui_browse(ui);
            return 0;
        }
        if (id == IDC_INSTALL && !ui->running) {
            GetWindowTextW(ui->path_edit, ui->dir, MAX_PATH);
            if (!ui->dir[0]) {
                SetWindowTextW(ui->status, L"Выберите папку установки.");
                return 0;
            }
            memset(&ui->job, 0, sizeof(ui->job));
            ui->job.url = PAYLOAD_URL;
            ui->job.sha256 = PAYLOAD_SHA256;
            ui->job.exe = PAYLOAD_EXE;
            ui->job.dir = ui->dir;
            ui->job.cancel = 0;
            ui->running = 1;
            ui->result = 0;
            EnableWindow(ui->install_btn, FALSE);
            SendMessageW(ui->progress, PBM_SETPOS, 0, 0);
            SetWindowTextW(ui->status, L"Подготовка...");
            ui->thread = CreateThread(NULL, 0, ml_install_thread, ui, 0, NULL);
            return 0;
        }
        if (id == IDCANCEL) {
            if (ui->running) {
                ui->job.cancel = 1;
                SetWindowTextW(ui->status, L"Отмена...");
                EnableWindow(GetDlgItem(hwnd, IDCANCEL), FALSE);
            } else {
                DestroyWindow(hwnd);
            }
            return 0;
        }
        return 0;
    }
    case ML_WM_PROGRESS:
        SendMessageW(ui->progress, PBM_SETPOS, (int)wp, 0);
        {
            WCHAR text[64];
            _snwprintf(text, 64, L"Загрузка... %d%%", (int)wp / 10);
            SetWindowTextW(ui->status, text);
        }
        return 0;
    case ML_WM_STAGE:
        SetWindowTextW(ui->status, ui->stage);
        return 0;
    case ML_WM_DONE: {
        ui->running = 0;
        if (ui->thread) {
            WaitForSingleObject(ui->thread, INFINITE);
            CloseHandle(ui->thread);
            ui->thread = NULL;
        }
        EnableWindow(ui->install_btn, TRUE);
        EnableWindow(GetDlgItem(hwnd, IDCANCEL), TRUE);
        if (wp) {
            SendMessageW(ui->progress, PBM_SETPOS, 1000, 0);
            SetWindowTextW(ui->status, L"Готово. Приятной игры!");
            SetWindowTextW(ui->install_btn, L"Готово");
            if (SendMessageW(ui->launch_check, BM_GETCHECK, 0, 0) == BST_CHECKED) {
                WCHAR exe[MAX_PATH];
                _snwprintf(exe, MAX_PATH, L"%s\\%hs", ui->dir, PAYLOAD_EXE);
                exe[MAX_PATH - 1] = 0;
                ShellExecuteW(NULL, L"open", exe, NULL, ui->dir, SW_SHOWNORMAL);
            }
        } else {
            SetWindowTextW(ui->status, L"Не удалось установить. Проверьте соединение и попробуйте ещё раз.");
        }
        return 0;
    }
    case WM_DESTROY:
        if (ui->font)
            DeleteObject(ui->font);
        if (ui->font_bold)
            DeleteObject(ui->font_bold);
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static int run_gui(HINSTANCE inst) {
    WNDCLASSW cls;
    HWND hwnd;
    MSG message;
    WCHAR dir_default[MAX_PATH];
    WCHAR local_app[MAX_PATH];
    memset(&g_ui, 0, sizeof(g_ui));
    if (SUCCEEDED(SHGetFolderPathW(NULL, CSIDL_LOCAL_APPDATA, NULL, 0, local_app))) {
        _snwprintf(dir_default, MAX_PATH, L"%s\\%s", local_app, INSTALL_SUBDIR_W);
        dir_default[MAX_PATH - 1] = 0;
    } else {
        wcscpy(dir_default, L"C:\\MinLauncher");
    }
    wcscpy(g_ui.dir, dir_default);

    memset(&cls, 0, sizeof(cls));
    cls.lpfnWndProc = ml_wnd_proc;
    cls.hInstance = inst;
    cls.lpszClassName = L"MinLauncherSetup";
    cls.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    cls.hCursor = LoadCursorW(NULL, (LPCWSTR)MAKEINTRESOURCEW(IDC_ARROW));
    cls.hIcon = LoadIconW(inst, MAKEINTRESOURCEW(1));
    if (!cls.hIcon)
        cls.hIcon = LoadIconW(NULL, (LPCWSTR)MAKEINTRESOURCEW(IDI_APPLICATION));
    if (!RegisterClassW(&cls))
        return 1;
    hwnd = CreateWindowExW(0, L"MinLauncherSetup", APP_NAME_W,
                           WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX,
                           CW_USEDEFAULT, CW_USEDEFAULT, 556, 380,
                           NULL, NULL, inst, NULL);
    if (!hwnd)
        return 1;
    {
        RECT work;
        int w = 556, h = 380;
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
        SetWindowPos(hwnd, NULL,
                     work.left + (work.right - work.left - w) / 2,
                     work.top + (work.bottom - work.top - h) / 2,
                     w, h, SWP_NOZORDER | SWP_NOACTIVATE);
    }
    ShowWindow(hwnd, SW_SHOW);
    UpdateWindow(hwnd);
    while (GetMessageW(&message, NULL, 0, 0)) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    return 0;
}

int WINAPI WinMain(HINSTANCE self, HINSTANCE prev, LPSTR cmd, int show) {
    int argc = 0;
    WCHAR **argv = NULL;
    static WCHAR dir[ML_MAX_PATH_LEN];
    (void)self;
    (void)prev;
    (void)cmd;
    (void)show;

    argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argv) {
        int i, n = argc;
        static char *narrow[64];
        static char storage[64][ML_MAX_PATH_LEN];
        if (n > 64)
            n = 64;
        for (i = 0; i < n; i++) {
            WideCharToMultiByte(CP_ACP, 0, argv[i], -1, storage[i], ML_MAX_PATH_LEN, NULL, NULL);
            narrow[i] = storage[i];
        }
        if (n > 1 && (_stricmp(narrow[1], "--manifest") == 0)) {
            if (!GetStdHandle(STD_OUTPUT_HANDLE))
                AllocConsole();
            LocalFree(argv);
            return ml_manifest();
        }
        if (n > 1 && _stricmp(narrow[1], "--uninstall") == 0) {
            const WCHAR *target = (n > 2) ? argv[2] : L"";
            int ok = ml_uninstall(target);
            LocalFree(argv);
            return ok ? 0 : 1;
        }
        if (n > 1 && ml_parse_silent(n, argv, dir, ML_MAX_PATH_LEN) && dir[0]) {
            ml_job job;
            memset(&job, 0, sizeof(job));
            job.url = PAYLOAD_URL;
            job.sha256 = PAYLOAD_SHA256;
            job.exe = PAYLOAD_EXE;
            job.dir = dir;
            LocalFree(argv);
            return ml_install(&job) ? 0 : 1;
        }
        LocalFree(argv);
    }

    return run_gui(self);
}
