import array
import atexit
import os
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
from unittest import mock

import numpy as np
import soxr
from PySide6.QtWidgets import QWidget

from spartan_live import (
    App,
    Choice,
    LiveAudio,
    ProcessLoopbackStream,
    WINDOW_AUDIO_LABEL,
    WINDOW_AUDIO_TOKEN,
    WindowVideoFeeder,
    _QtVar,
    _WGCWindowGrabber,
    account_credentials,
    credentials_denied,
    reap_retired,
    audience_counts,
    audience_kind_mark,
    audience_people,
    audience_status,
    build_replay_save_command,
    clean_nick,
    clean_display_nick,
    clean_restream_url,
    filter_audience,
    apply_startup,
    build_command,
    build_mux_command,
    capture_stalled,
    capture_input,
    fit_aspect_box,
    list_windows,
    match_output_index,
    monitor_label,
    prefer_capture,
    dxgi_adapter_capture_score,
    pick_best_dxgi_adapter,
    capture_clock_wait_s,
    capture_rate_poor,
    wgc_miss_limit,
    BORDER_MODE_AUTO,
    BORDER_MODE_BORDERLESS,
    BORDER_MODE_PERFORMANCE,
    borderless_capture_supported,
    border_mode_from_setting,
    probe_verdict,
    probe_window_printwindow,
    window_capture_plan,
    format_dxgi_adapters_log,
    format_capture_target_log,
    plan_audio,
    ready_replay_segments,
    start_action_label,
    progress_seconds,
    progress_speed,
    network_slow_streak,
    clamp_gain,
    peak_level,
    valid_saved_geom,
    video_clock,
    wav_header,
    window_label,
    downmix_float,
    merge_playback,
    next_chunk,
    chosen_pc_audio,
    clean_host,
    encoder_args,
    monitor_within_ceiling,
    parse_quality,
    explain_error,
    acquire_single_instance,
    release_single_instance,
    prune_log_text,
    rtmp_url,
    parse_server,
    clean_room_list,
    run_with_timeout,
    list_sound_devices,
    looks_like_ip,
    notify_targets,
    center_on_workarea,
    fit_icon_pixels,
    icon_content_box,
    presence_icon,
    resize_hit_test,
    scale_filter,
    scroll_bars_needed,
    taskbar_exstyle,
    tray_action,
    size_hold,
    startup_command,
    system_default_playback,
    usable_encoders,
    valid_nick,
)

import spartan_live

# A suíte não escreve no log da máquina. Sem isso, as recusas de teste
# (401/429/500), o "stop falhou" e o "captura parada ... frames=120" caíam no
# %APPDATA%\SpartanLive\spartan.log e se misturavam com a live de verdade.
_TEST_LOG_DIR = tempfile.mkdtemp(prefix="spartan-teste-log-")
_TEST_LOG = os.path.join(_TEST_LOG_DIR, "spartan.log")
spartan_live.log_path = lambda: _TEST_LOG
atexit.register(shutil.rmtree, _TEST_LOG_DIR, True)


class PublisherTests(unittest.TestCase):
    def test_olho_e_ampulheta_separam_conta_e_link(self):
        self.assertEqual(audience_counts({"viewers": 2, "guests": 3, "permanent": 1}), (2, 3, 1))
        self.assertEqual(audience_counts({"viewers": "4"}), (4, 0, 0))
        self.assertEqual(audience_counts({}), (0, 0, 0))
        self.assertEqual(audience_status(2, 0, 0), ["👁 2 assistindo", "⏳ 0 pelo link", "∞ 0 permanente"])
        self.assertEqual(audience_status(0, 3, 0), ["👁 0 assistindo", "⏳ 3 pelo link", "∞ 0 permanente"])
        self.assertEqual(audience_status(1, 4, 2), ["👁 1 assistindo", "⏳ 4 pelo link", "∞ 2 permanente"])
        self.assertEqual(audience_status(0, 0, 0), [])
        self.assertEqual(clean_display_nick("  Jose  "), "Jose")
        self.assertEqual(clean_display_nick("Jose Silva"), "Jose Silva")
        self.assertEqual(clean_display_nick("  João  "), "")
        self.assertEqual(clean_display_nick("Jose\u0301"), "")
        self.assertEqual(clean_display_nick("A"), "")
        self.assertEqual(clean_display_nick("ok<script>"), "")
        self.assertEqual(audience_kind_mark("owner"), "👁")
        self.assertEqual(audience_kind_mark("temporary"), "⏳")
        self.assertEqual(audience_kind_mark("permanent"), "∞")
        people = audience_people({
            "viewers": 2,
            "people": [
                {"nick": "Renato", "kind": "temporary"},
                {"nick": "Adi", "kind": "owner"},
                {"nick": "x", "kind": "owner"},
                {"nick": "Hack", "kind": "nope"},
            ],
        })
        self.assertEqual([row["nick"] for row in people], ["Adi", "Renato"])
        self.assertEqual(
            [row["nick"] for row in filter_audience(people, "owner")],
            ["Adi"],
        )

    def test_sessao_de_janela_fecha_sem_estar_aberta(self):
        grabber = _WGCWindowGrabber(0)
        grabber.close()
        self.assertFalse(grabber.active)
        self.assertFalse(grabber._ro_inited)

    def test_troca_solta_o_processo_antigo_sem_fechar_o_cano_da_live(self):
        class Pipe:
            def __init__(self):
                self.closed = False

            def close(self):
                self.closed = True

        class Proc:
            def __init__(self, running):
                self.stdout = Pipe()
                self.stderr = Pipe()
                self._code = None if running else 0
                self.waited = False

            def poll(self):
                return self._code

            def wait(self, timeout=None):
                self.waited = True
                if self._code is None:
                    raise subprocess.TimeoutExpired("ffmpeg", timeout)
                return self._code

        running = Proc(True)
        done = Proc(False)
        active = Proc(False)
        kept = reap_retired([running, done, active], active_ids={id(active)})
        self.assertEqual(kept, [running, active])
        self.assertTrue(running.waited)
        self.assertFalse(done.waited)
        self.assertFalse(running.stdout.closed)
        self.assertFalse(running.stderr.closed)
        self.assertFalse(done.stdout.closed)
        self.assertFalse(done.stderr.closed)

    def test_nick(self):
        self.assertTrue(valid_nick("ana"))
        self.assertFalse(valid_nick("a"))
        self.assertFalse(valid_nick("com espaco"))
        self.assertFalse(valid_nick("josé"))
        self.assertFalse(valid_nick("josé_2"))
        self.assertFalse(valid_nick("ana!"))
        self.assertFalse(valid_nick("x" * 25))
        # A conta do site é minúscula: "Ana" e "ana" seriam duas contas diferentes.
        self.assertFalse(valid_nick("Ana"))
        self.assertEqual(clean_nick("  Ana  "), "ana")
        self.assertEqual(clean_nick("José Silva"), "jossilva")
        self.assertEqual(clean_nick("ana!"), "ana")
        self.assertEqual(clean_nick("A" * 30), "a" * 24)

    def test_conta_do_site_e_o_apelido(self):
        # Opção 1: o caminho publicado é o usuário, e a senha vem do campo Senha.
        self.assertEqual(account_credentials(" Ana ", "segredo"), ("ana", "segredo"))
        self.assertEqual(account_credentials("ana", ""), ("", ""))
        self.assertEqual(account_credentials("", "segredo"), ("", ""))
        self.assertEqual(account_credentials("a", "segredo"), ("", ""))
        self.assertEqual(account_credentials("josé", "segredo"), ("", ""))
        self.assertTrue(credentials_denied("auth"))
        self.assertFalse(credentials_denied("net"))
        self.assertFalse(credentials_denied(""))

    def test_url_de_publicacao_leva_a_conta_no_caminho(self):
        account = account_credentials("Ana", "senha da ana")
        publish = {"host": "live.exemplo.net", "port": 1935}
        publish["user"], publish["password"] = account
        self.assertEqual(
            rtmp_url(publish, account[0]),
            "rtmp://live.exemplo.net:1935/ana?user=ana&pass=senha%20da%20ana",
        )

    def test_aviso_pelo_dominio_usa_o_site_e_o_ip_usa_a_porta_local(self):
        self.assertTrue(looks_like_ip("192.168.1.10"))
        self.assertTrue(looks_like_ip("203.0.113.10"))
        self.assertFalse(looks_like_ip("live.exemplo.net"))
        self.assertEqual(
            notify_targets("live.exemplo.net", "stop"),
            ["https://live.exemplo.net/api/stop"],
        )
        self.assertEqual(
            notify_targets("192.168.1.10", "claim"),
            ["http://192.168.1.10:8097/api/claim"],
        )
        self.assertEqual(
            notify_targets("live.exemplo.net", "switch"),
            ["https://live.exemplo.net/api/switch"],
        )
        # IP público nunca recebe senha por HTTP; use o domínio https.
        self.assertEqual(notify_targets("8.8.8.8", "thumb"), [])

    def test_abrir_com_o_windows_so_abre_o_programa(self):
        command = startup_command(r"C:\Apps\SpartanLive.exe")
        self.assertEqual(command, r'"C:\Apps\SpartanLive.exe"')
        self.assertNotIn("transmit", command.lower())
        store = {}
        apply_startup(True, r"C:\Apps\SpartanLive.exe", store)
        self.assertEqual(store, {"SpartanLive": r'"C:\Apps\SpartanLive.exe"'})
        apply_startup(False, r"C:\Apps\SpartanLive.exe", store)
        self.assertEqual(store, {})

    def test_arquivo_unico_acha_o_arquivo_ao_lado_do_programa(self):
        import spartan_live
        folder = tempfile.mkdtemp()
        name = "spartan-marker.txt"
        path = os.path.join(folder, name)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write("ok")
        original = spartan_live.app_dir
        try:
            spartan_live.app_dir = lambda: folder
            self.assertEqual(spartan_live.existing_file(name), path)
        finally:
            spartan_live.app_dir = original
            os.remove(path)
            os.rmdir(folder)

    def test_log_esquece_linhas_com_mais_de_30_dias(self):
        now = time.mktime(time.strptime("2026-10-10T12:00:00", "%Y-%m-%dT%H:%M:%S"))
        old = "2026-08-01T12:00:00 inicio antigo\n"
        fresh = "2026-10-09T12:00:00 inicio novo\n"
        junk = "sem data\n"
        self.assertEqual(prune_log_text(old + junk + fresh, now), fresh)

    def test_rtmp_esconde_a_senha_na_montagem_sem_quebrar_url(self):
        url = rtmp_url({"host": "http://192.168.1.10:8097/", "port": 1935, "user": "publisher", "password": "abc"}, "Ana_1")
        self.assertEqual(url, "rtmp://192.168.1.10:1935/Ana_1?user=publisher&pass=abc")

    def test_link_da_sala_e_rtmps_com_token(self):
        self.assertEqual(
            parse_server("https://spartanlive.example.com/rpg/"),
            ("spartanlive.example.com", "rpg"),
        )
        self.assertEqual(parse_server("192.168.1.10"), ("192.168.1.10", ""))
        self.assertEqual(parse_server("https://spartanlive.example.com"), ("spartanlive.example.com", ""))
        url = rtmp_url({
            "host": "spartanlive.example.com",
            "rtmp_host": "spartanlive.example.com",
            "rtmps": True,
            "port": 1936,
            "room": "rpg",
            "user": "ana",
            "token": "tok_123",
        }, "ana")
        self.assertEqual(
            url,
            "rtmps://spartanlive.example.com:1936/rpg/ana?user=ana&pass=tok_123",
        )
        self.assertEqual(
            rtmp_url({"host": "spartanlive.example.com", "port": 1935, "room": "", "user": "ana", "token": "tok_123"}, "ana"),
            "rtmp://spartanlive.example.com:1935/ana?user=ana&pass=tok_123",
        )
        self.assertEqual(
            clean_room_list([{"id": "principal", "slug": "", "name": "Sala principal"}]),
            [{"id": "principal", "slug": "", "name": "Sala principal", "url": ""}],
        )
        self.assertEqual(clean_host("192.168.1.10"), "192.168.1.10")
        self.assertEqual(clean_host("https://live.exemplo.net/sala"), "live.exemplo.net")

    def test_comando_full_hd(self):
        command = build_command(
            "ffmpeg.exe",
            "ddagrab",
            "h264_nvenc",
            60,
            {"left": 0, "top": 0, "width": 2560, "height": 1440},
            0,
            "rtmp://servidor/nick",
        )
        self.assertIn("1920:1080", command[command.index("-filter:v") + 1])
        self.assertIn("hwdownload", command[command.index("-filter:v") + 1])
        self.assertIn("draw_mouse=1", " ".join(command))
        self.assertIn("lavfi", command)
        self.assertNotIn("gdigrab", command)
        self.assertIn("h264_nvenc", command)
        self.assertIn("-an", command)
        self.assertIn("10M", encoder_args("h264_nvenc", 60))
        self.assertIn("20M", encoder_args("h264_nvenc", 60))
        self.assertIn("6M", encoder_args("h264_nvenc", 30))
        cpu60 = encoder_args("libx264", 60, 1080)
        self.assertIn("10M", cpu60)
        self.assertIn("20M", cpu60)
        self.assertIn("veryfast", cpu60)
        light = build_command(
            "ffmpeg.exe", "gdigrab", "libx264", 30,
            {"left": 0, "top": 0, "width": 1920, "height": 1080},
            0, "rtmp://servidor/nick", False, 1280, 720,
        )
        self.assertIn("1280:720", light[light.index("-filter:v") + 1])
        self.assertNotIn("hwdownload", light[light.index("-filter:v") + 1])
        self.assertIn("4M", encoder_args("libx264", 30, 720))
        self.assertIn("6M", encoder_args("libx264", 60, 720))
        self.assertIn("ultrafast", encoder_args("libx264", 60, 720))
        self.assertEqual(parse_quality(None, 30)[0], "1080p30")
        self.assertEqual(parse_quality("720p 60")[0], "720p60")
        self.assertEqual(command[-1], "rtmp://servidor/nick")
        self.assertNotIn("-thread_queue_size", command)
        self.assertNotIn("-fps_mode:v", command)

    def test_tela_grande_reduz_na_placa_e_janela_espera_o_tamanho(self):
        wide = {"left": 0, "top": 0, "width": 2560, "height": 1440}
        command = build_command(
            "ffmpeg.exe", "ddagrab", "h264_nvenc", 60, wide, 0, "rtmp://servidor/nick",
            gpu_scale="amf",
        )
        video_filter = command[command.index("-filter:v") + 1]
        self.assertIn("vpp_amf=w=1920:h=1080", video_filter)
        self.assertIn("hwdownload", video_filter)
        self.assertNotIn("lanczos", video_filter)
        four_k = build_command(
            "ffmpeg.exe", "ddagrab", "h264_nvenc", 60,
            {"left": 0, "top": 0, "width": 3840, "height": 2160},
            0, "rtmp://servidor/nick", gpu_scale="cuda",
        )
        four_filter = four_k[four_k.index("-filter:v") + 1]
        self.assertIn("scale_cuda=w=1920:h=1080", four_filter)
        beyond = build_command(
            "ffmpeg.exe", "ddagrab", "h264_nvenc", 60,
            {"left": 0, "top": 0, "width": 7680, "height": 4320},
            0, "rtmp://servidor/nick", gpu_scale="amf",
        )
        beyond_filter = beyond[beyond.index("-filter:v") + 1]
        self.assertIn("lanczos", beyond_filter)
        self.assertNotIn("vpp_amf", beyond_filter)
        self.assertFalse(monitor_within_ceiling(7680, 4320))
        self.assertTrue(monitor_within_ceiling(3840, 2160))
        same = build_command(
            "ffmpeg.exe", "ddagrab", "h264_nvenc", 60,
            {"left": 0, "top": 0, "width": 1920, "height": 1080},
            0, "rtmp://servidor/nick", gpu_scale="amf",
        )
        self.assertIn("lanczos", same[same.index("-filter:v") + 1])
        window = scale_filter(1920, 1080, "window", 2560, 1440, "amf")
        self.assertEqual(window, "format=yuv420p")
        sample, since, settled = size_hold((1500, 600), 0.0, 1500, 600, 2.9)
        self.assertIsNone(settled)
        sample, since, settled = size_hold(sample, since, 1920, 1080, 3.0)
        self.assertIsNone(settled)
        _sample, _since, settled = size_hold(sample, since, 1920, 1080, 6.0)
        self.assertEqual(settled, (1920, 1080))
        _sample, _since, settled = size_hold((1920, 1080), 0.0, 0, 0, 10.0)
        self.assertIsNone(settled)

    def test_ponteiro_usa_o_ddagrab_na_tela_certa(self):
        self.assertEqual(prefer_capture(" .. ddagrab           |->V       Grab\n"), "ddagrab")
        self.assertEqual(prefer_capture(" T. gdigrab\n"), "gdigrab")
        self.assertEqual(prefer_capture(""), "gdigrab")
        outputs = [
            {"left": 0, "top": 0, "width": 1920, "height": 1080},
            {"left": 1920, "top": 0, "width": 1920, "height": 1080},
        ]
        self.assertEqual(match_output_index({"left": 1920, "top": 0}, outputs), 1)
        self.assertIsNone(match_output_index({"left": 5, "top": 5}, outputs))
        command = capture_input(
            "ddagrab", 60,
            {"left": 1920, "top": 0, "width": 1920, "height": 1080, "output": 1},
            0,
        )
        self.assertIn("output_idx=1", command[-1])
        self.assertIn("draw_mouse=1", command[-1])
        self.assertEqual(command[:3], ["-f", "lavfi", "-i"])

    def test_placa_dedicada_ganha_da_igpu_no_wgc(self):
        igpu = {"description": "AMD Radeon(TM) Graphics", "vendor_id": 0x1002, "dedicated_vram": 512 * 1024 * 1024}
        nvidia = {"description": "NVIDIA GeForce RTX 4070 Ti", "vendor_id": 0x10DE, "dedicated_vram": 12 * 1024 * 1024 * 1024}
        basic = {"description": "Microsoft Basic Render Driver", "vendor_id": 0x1414, "dedicated_vram": 0}
        self.assertLess(
            dxgi_adapter_capture_score(igpu["description"], igpu["vendor_id"], igpu["dedicated_vram"]),
            dxgi_adapter_capture_score(nvidia["description"], nvidia["vendor_id"], nvidia["dedicated_vram"]),
        )
        self.assertEqual(dxgi_adapter_capture_score(basic["description"], basic["vendor_id"], basic["dedicated_vram"]), -1)
        self.assertEqual(pick_best_dxgi_adapter([basic, igpu, nvidia]), 2)
        self.assertEqual(pick_best_dxgi_adapter([igpu, nvidia]), 1)
        self.assertEqual(pick_best_dxgi_adapter([]), -1)
        self.assertEqual(capture_clock_wait_s("window"), 10.0)
        self.assertEqual(capture_clock_wait_s("ddagrab"), 4.0)
        self.assertEqual(wgc_miss_limit(30), 30)
        self.assertEqual(wgc_miss_limit(60), 60)
        self.assertEqual(wgc_miss_limit(15), 30)
        self.assertIn("pick=NVIDIA", format_dxgi_adapters_log([igpu, nvidia], 1))
        self.assertEqual(format_dxgi_adapters_log([]), "gpus=nenhuma")
        self.assertIn("alvo=window exe=game.exe", format_capture_target_log({
            "kind": "window", "exe": "game.exe", "hwnd": 42, "pid": 7, "title": "Boss Fight",
        }))
        self.assertIn("alvo=screen 1920x1080", format_capture_target_log({
            "left": 0, "top": 0, "width": 1920, "height": 1080, "output": 1,
        }))

    def test_comando_com_som_do_pc(self):
        relay = "tcp://127.0.0.1:17961"
        command = build_command(
            "ffmpeg.exe", "gdigrab", "h264_amf", 30,
            {"left": 0, "top": 0, "width": 1920, "height": 1080},
            1, "rtmp://servidor/nick", True, relay=relay,
        )
        self.assertNotIn("pipe:0", command)
        self.assertNotIn("s16le", command)
        self.assertNotIn("aresample", command)
        self.assertNotIn("cfr", command)
        self.assertIn("passthrough", command)
        self.assertIn("-an", command)
        self.assertNotIn("-thread_queue_size", command)
        self.assertEqual(command[-1], relay)
        self.assertIn("-use_wallclock_as_timestamps", command)
        mux = build_mux_command("ffmpeg.exe", r"\\.\pipe\spartan-live-test", relay, 0.085, "rtmp://servidor/nick")
        self.assertIn("0.085000", mux)
        self.assertIn("aac", mux)
        self.assertIn("160k", mux)
        self.assertIn("copy", mux)
        self.assertNotIn("aresample", mux)
        self.assertNotIn("cfr", mux)
        self.assertEqual(mux[-1], "rtmp://servidor/nick")
        gold = list(mux)
        with_replay = build_mux_command(
            "ffmpeg.exe", r"\\.\pipe\spartan-live-test", relay, 0.085, "rtmp://servidor/nick",
            replay_dir=r"C:\replay",
        )
        self.assertEqual(with_replay[:len(gold)], gold)
        self.assertIn("rtmp://servidor/nick", with_replay)
        self.assertIn("-segment_wrap", with_replay)
        self.assertIn("300", with_replay)
        self.assertNotIn("aresample", with_replay)
        self.assertNotIn("cfr", with_replay)
        self.assertTrue(with_replay[-1].endswith("seg_%03d.ts"))
        restream = "rtmp://192.168.1.10:1936/live/spartan.stream?token=segredo"
        with_restream = build_mux_command(
            "ffmpeg.exe", r"\\.\pipe\spartan-live-test", relay, 0.085, "rtmp://servidor/nick",
            restream=restream,
        )
        self.assertEqual(with_restream[:len(gold)], gold)
        self.assertEqual(with_restream[-1], restream)
        self.assertEqual(with_restream.count("rtmp://servidor/nick"), 1)
        self.assertNotIn("aresample", with_restream)
        self.assertNotIn("cfr", with_restream)
        only_restream = build_mux_command(
            "ffmpeg.exe", r"\\.\pipe\spartan-live-test", relay, 0.085, "",
            restream=restream,
        )
        self.assertEqual(only_restream[-1], restream)
        self.assertNotIn("rtmp://servidor/nick", only_restream)
        both_and_replay = build_mux_command(
            "ffmpeg.exe", r"\\.\pipe\spartan-live-test", relay, 0.085, "rtmp://servidor/nick",
            replay_dir=r"C:\replay",
            restream=restream,
        )
        self.assertEqual(both_and_replay[:len(gold)], gold)
        self.assertTrue(both_and_replay[-1].endswith("seg_%03d.ts"))
        self.assertIn(restream, both_and_replay)
        only_replay = build_mux_command(
            "ffmpeg.exe", r"\\.\pipe\spartan-live-test", relay, 0.085, "",
            replay_dir=r"C:\replay",
        )
        flv_at = len(gold) - 1 - gold[::-1].index("-f")
        self.assertEqual(gold[flv_at:flv_at + 2], ["-f", "flv"])
        self.assertEqual(only_replay[:flv_at], gold[:flv_at])
        self.assertEqual(only_replay[flv_at:flv_at + 2], ["-f", "segment"])
        self.assertTrue(only_replay[-1].endswith("seg_%03d.ts"))
        self.assertNotIn("flv", only_replay)
        self.assertNotIn("aresample", only_replay)
        self.assertNotIn("cfr", only_replay)
        self.assertIn("copy", only_replay)
        self.assertIn("aac", only_replay)
        self.assertIn("160k", only_replay)
        self.assertIn("-segment_wrap", only_replay)
        self.assertIn("300", only_replay)
        self.assertEqual(start_action_label(True, "", False), "Transmitir")
        self.assertEqual(start_action_label(False, "rtmp://x", False), "Transmitir")
        self.assertEqual(start_action_label(False, "", True), "Guardar")
        self.assertEqual(start_action_label(False, "", False), "Transmitir")
        self.assertEqual(start_action_label(True, "", True), "Transmitir")
        save = build_replay_save_command("ffmpeg.exe", r"C:\replay\concat.txt", r"C:\Videos\clipe.mp4")
        self.assertEqual(save[0], "ffmpeg.exe")
        self.assertIn("concat", save)
        self.assertEqual(save[-1], r"C:\Videos\clipe.mp4")
        self.assertEqual(video_clock("Duration: N/A, start: 1791758504.670458, bitrate: 1"), 1791758504.670458)
        self.assertIsNone(video_clock("start: 0.000000"))
        self.assertEqual(wav_header()[:4], b"RIFF")
        self.assertEqual(ready_replay_segments([]), [])
        self.assertEqual(ready_replay_segments(["a.ts"]), [])
        self.assertEqual(ready_replay_segments(["a.ts", "b.ts"]), ["a.ts"])
        self.assertEqual(ready_replay_segments(["a.ts", "b.ts", "c.ts"]), ["a.ts", "b.ts"])
        self.assertEqual(clean_restream_url(""), "")
        self.assertEqual(clean_restream_url("  rtmp://10.0.0.8:1936/live/x.stream?token=a  "), "rtmp://10.0.0.8:1936/live/x.stream?token=a")
        self.assertEqual(clean_restream_url("https://exemplo.com"), "")
        self.assertEqual(clean_restream_url("rtmp://host/live x"), "")

    def test_comando_com_som_e_microfone(self):
        command = build_command(
            "ffmpeg.exe", "gdigrab", "libx264", 30,
            {"left": 0, "top": 0, "width": 1920, "height": 1080},
            0, "rtmp://servidor/nick", True, relay="tcp://127.0.0.1:17962",
        )
        self.assertEqual(command.count("desktop"), 1)
        self.assertNotIn("pipe:0", command)
        mux = build_mux_command("ffmpeg.exe", r"\\.\pipe\spartan-live-test", "tcp://127.0.0.1:17962", 0.1, "rtmp://servidor/nick")
        self.assertIn("aac", mux)

    def test_som_padrao_segue_o_windows_e_nao_um_aparelho_fixo(self):
        devices = [
            "SteelSeries Sonar - Gaming [Loopback]",
            "Alto-falantes (Realtek) [Loopback]",
        ]
        speakers = devices[1]
        self.assertEqual(chosen_pc_audio(None, devices, speakers), speakers)
        self.assertEqual(chosen_pc_audio("", devices, speakers), "")
        self.assertEqual(chosen_pc_audio("Headset que não existe", devices, speakers), speakers)
        self.assertEqual(chosen_pc_audio(devices[0], devices, speakers), devices[0])
        self.assertNotIn("gaming", chosen_pc_audio(None, devices, speakers).lower())

    def test_captura_parada_so_depois_do_primeiro_quadro(self):
        now = 10.0
        self.assertFalse(capture_stalled(0, 0.0, now))
        self.assertFalse(capture_stalled(10, 8.0, now))
        self.assertTrue(capture_stalled(10, 4.0, now))

    def test_buffer_nao_apaga_o_som_acumulado(self):
        live = LiveAudio("pc", "")
        live.buf.extend(b"\x01\x00" * 30000)
        live._trim()
        self.assertGreater(len(live.buf), 3840 * 8)

    def test_96k_mantem_o_tom_e_corta_o_agudo(self):
        rate = 96000
        frames = rate // 10
        t = np.arange(frames, dtype=np.float32) / rate
        tone = np.sin(2 * np.pi * 1000 * t)
        high = np.sin(2 * np.pi * 40000 * t)
        rs = soxr.ResampleStream(rate, 48000, 2, dtype="float32", quality=soxr.VHQ)
        out = rs.resample_chunk(np.column_stack((tone, tone)).astype(np.float32), last=True)
        self.assertGreater(len(out), frames * 0.4)
        self.assertLess(len(out), frames * 0.6)
        self.assertGreater(float(np.max(np.abs(out))), 0.5)
        rs_high = soxr.ResampleStream(rate, 48000, 2, dtype="float32", quality=soxr.VHQ)
        aliased = rs_high.resample_chunk(np.column_stack((high, high)).astype(np.float32), last=True)
        steady = aliased[len(aliased) // 4: (3 * len(aliased)) // 4]
        self.assertLess(float(np.max(np.abs(steady))), 0.02)

    def test_downmix_inclui_o_canal_central(self):
        samples = array.array("h", [0, 0, 16384, 0, 0, 0, 0, 0])
        stereo = downmix_float(samples.tobytes(), 8, "int16")
        self.assertGreater(float(stereo[0, 0]), 0.2)
        self.assertGreater(float(stereo[0, 1]), 0.2)
        mono = array.array("h", [16000])
        both = downmix_float(mono.tobytes(), 1, "int16")
        self.assertAlmostEqual(float(both[0, 0]), float(both[0, 1]), places=3)

    def test_lista_de_som_nao_perde_o_auxiliar(self):
        names = merge_playback(["Gaming [Loopback]", "Aux [Loopback]", "Gaming [Loopback]", "Media [Loopback]"])
        self.assertEqual(names, ["Gaming [Loopback]", "Aux [Loopback]", "Media [Loopback]"])

    def test_falta_de_som_vira_silencio_e_nao_repete(self):
        held = bytearray(b"\x7f\x7f")
        self.assertEqual(next_chunk(held, 8), bytes(8))
        self.assertEqual(bytes(held), b"\x7f\x7f")
        ready = bytearray(b"\x01\x02\x03\x04")
        self.assertEqual(next_chunk(ready, 4), b"\x01\x02\x03\x04")
        self.assertEqual(len(ready), 0)

    def test_som_sai_na_ordem_e_nao_vira_silencio(self):
        frame = 3840
        buf = bytearray(b"\x01" * frame + b"\x02" * frame)
        silence, take = plan_audio(buf, frame * 10, frame)
        self.assertEqual((silence, take), (0, frame))
        self.assertEqual(bytes(buf), b"\x01" * frame + b"\x02" * frame)
        self.assertEqual(next_chunk(buf, frame), b"\x01" * frame)

    def test_excesso_grande_sai_e_buraco_vazio_e_silencio(self):
        frame = 3840
        quiet = bytearray()
        silence, take = plan_audio(quiet, frame * 10, frame)
        self.assertEqual((silence, take), (frame, 0))
        huge = bytearray((b"\x01" * frame) + (b"\x02" * (frame * 19)))
        silence, take = plan_audio(huge, frame * 10, frame)
        self.assertEqual((silence, take), (0, frame))
        self.assertLess(len(huge), frame * 10)
        self.assertTrue(bytes(huge).endswith(b"\x02" * frame))
        self.assertAlmostEqual(progress_seconds("out_time_us=1500000"), 1.5)
        self.assertAlmostEqual(progress_seconds("out_time=00:00:01.250000"), 1.25)
        self.assertIsNone(progress_seconds("frame=10"))

    def test_mistura_pc_e_microfone(self):
        live = LiveAudio("pc", "mic")
        live.queues = {
            "pc": np.array([[0.5, 0.0]], np.float32),
            "mic": np.array([[0.25, 0.0]], np.float32),
        }
        live._mix_ready()
        mixed = np.frombuffer(bytes(live.buf[:4]), dtype=np.int16)
        self.assertGreater(int(mixed[0]), 20000)
        self.assertEqual(len(live.queues["pc"]), 0)
        clipped = LiveAudio("pc", "mic")
        clipped.queues = {
            "pc": np.array([[1.0, 0.0]], np.float32),
            "mic": np.array([[1.0, 0.0]], np.float32),
        }
        clipped._mix_ready()
        limited = np.frombuffer(bytes(clipped.buf[:4]), dtype=np.int16)
        self.assertEqual(int(limited[0]), 32767)

    def test_abertura_nao_escreve_silencio_antes_da_captura(self):
        opened = []

        class Stream:
            def stop_stream(self):
                pass

            def close(self):
                pass

            def read(self, count, exception_on_overflow=False):
                time.sleep(0.05)
                return bytes(count * 4)

            def write(self, data):
                time.sleep(0.05)

        class Fake:
            def __init__(self):
                self.devices = [
                    {
                        "hostApi": 0, "name": "Speakers", "index": 1, "isLoopbackDevice": False,
                        "maxOutputChannels": 2, "maxInputChannels": 0, "defaultSampleRate": 48000,
                    },
                    {
                        "hostApi": 0, "name": "Speakers [Loopback]", "index": 2, "isLoopbackDevice": True,
                        "maxOutputChannels": 0, "maxInputChannels": 2, "defaultSampleRate": 48000,
                    },
                ]

            def get_host_api_info_by_type(self, _kind):
                return {"index": 0}

            def get_device_count(self):
                return len(self.devices)

            def get_device_info_by_index(self, index):
                return self.devices[index]

            def open(self, **kwargs):
                opened.append("out" if kwargs.get("output") else "in")
                return Stream()

            def terminate(self):
                pass

        live = LiveAudio("Speakers [Loopback]", "")
        live.audio = Fake()
        live._output_audio = Fake
        before = threading.active_count()
        live._open_devices()
        self.assertEqual(opened, ["out", "in"])
        self.assertEqual(threading.active_count(), before)
        live._start_pumps()
        self.assertGreater(threading.active_count(), before)
        live.close()

    def test_espera_do_som_tem_limite(self):
        with self.assertRaises(TimeoutError):
            run_with_timeout(lambda: time.sleep(1), 0.05)
        self.assertEqual(run_with_timeout(lambda: "ok", 1), "ok")

    def test_lista_da_interface_e_escura(self):
        Choice._ensure_app = None
        from spartan_live import _ensure_qt_app
        _ensure_qt_app()
        root = QWidget()
        try:
            variable = _QtVar("Alto-falantes")
            choice = Choice(root, variable, ["Alto-falantes", "Outro"], "#171717", "#1c1c1c", "#ececec", "#8d4545")
            choice.resize(300, 38)
            choice.redraw()
            self.assertEqual(choice.field.lower(), "#1c1c1c")
            choice.pick("Outro")
            self.assertEqual(variable.get(), "Outro")
            self.assertIsNone(choice.popup)
        finally:
            root.close()

    def test_janela_abre_no_centro_do_monitor_principal(self):
        self.assertEqual(center_on_workarea((0, 0, 1920, 1080), 560, 720), (680, 180))
        self.assertEqual(center_on_workarea((1920, 40, 3840, 1120), 560, 720), (2600, 220))
        self.assertEqual(center_on_workarea((10, 20, 100, 80), 560, 720), (10, 20))

    def test_bandeja_tira_o_botao_da_barra_e_a_janela_aberta_devolve(self):
        hidden = taskbar_exstyle(0x00040000, False)
        self.assertFalse(hidden & 0x00040000)
        self.assertTrue(hidden & 0x00000080)
        shown = taskbar_exstyle(hidden, True)
        self.assertTrue(shown & 0x00040000)
        self.assertFalse(shown & 0x00000080)

    def test_clique_na_bandeja_abre_mesmo_com_o_numero_do_icone(self):
        self.assertEqual(tray_action(0x0202), "open")
        self.assertEqual(tray_action(0x00010202), "open")
        self.assertEqual(tray_action(0x00010205), "menu")
        self.assertEqual(tray_action(0x0400), "open")
        self.assertEqual(tray_action(0), "")

    def test_o_desenho_do_icone_ignora_a_margem_vazia(self):
        pixels = bytearray(8 * 4 * 4)
        pixels[1 * 8 * 4 + 2 * 4 + 3] = 255
        pixels[2 * 8 * 4 + 5 * 4 + 3] = 255
        self.assertEqual(icon_content_box(8, 4, bytes(pixels)), (2, 1, 6, 3))

    def test_o_desenho_preenche_o_quadrado_da_bandeja(self):
        pixels = bytearray(10 * 10 * 4)
        for y in range(3, 7):
            for x in range(3, 7):
                index = (y * 10 + x) * 4
                pixels[index:index + 4] = bytes((16, 32, 48, 255))
        fitted = fit_icon_pixels(10, 10, bytes(pixels), 8)
        self.assertEqual(fitted[3], 255)
        self.assertEqual(fitted[(4 * 8 + 4) * 4 + 3], 255)
        self.assertEqual(fitted[(4 * 8 + 4) * 4 + 2], 48)

    def test_icone_da_bandeja_muda_quando_transmite(self):
        idle = presence_icon(False)
        live = presence_icon(True)
        self.assertTrue(os.path.basename(idle) == "Spartan-Live.ico")
        self.assertTrue(os.path.basename(live) == "Spartan-Live-ON.ico")
        self.assertNotEqual(os.path.normcase(idle), os.path.normcase(live))

    def test_icone_e_o_arquivo_pronto(self):
        path = os.path.join(os.path.dirname(__file__), "..", "assets", "Spartan-Live.ico")
        before = os.path.getmtime(path)
        with open(path, "rb") as handle:
            data = handle.read(6)
        reserved, kind = struct.unpack_from("<HH", data, 0)
        self.assertEqual((reserved, kind), (0, 1))
        self.assertEqual(os.path.getmtime(path), before)

    def test_ip_certo_nao_vira_erro_de_endereco(self):
        entrada = "Error opening input files: Invalid argument"
        self.assertNotIn("endereço do servidor", explain_error(entrada).lower())
        self.assertIn("aparelho de som", explain_error("Invalid audio channels").lower())
        self.assertIn("tela mudou", explain_error("[out#0/flv] Error closing file: Error number -10053 occurred").lower())
        self.assertIn(
            "recusou",
            explain_error("[out#0/flv] Server error: authentication failed\nError closing file -10053").lower(),
        )

    def test_instancia_unica_usa_mutex_do_windows(self):
        name = f"Local\\SpartanLive.Test.{os.getpid()}.{id(self)}"
        first, already_first = acquire_single_instance(name)
        self.assertTrue(first)
        self.assertFalse(already_first)
        second, already_second = acquire_single_instance(name)
        self.assertTrue(second)
        self.assertTrue(already_second)
        release_single_instance(second)
        release_single_instance(first)

    def test_microfone_nao_pega_a_saida_com_o_mesmo_nome(self):
        devices = [
            {"hostApi": 0, "name": "Microfone", "index": 3, "isLoopbackDevice": False, "maxInputChannels": 0, "maxOutputChannels": 2},
            {"hostApi": 0, "name": "Microfone", "index": 9, "isLoopbackDevice": False, "maxInputChannels": 2, "maxOutputChannels": 0},
        ]
        live = LiveAudio("", "Microfone")
        found = live._find(devices, 0, "Microfone", loopback=False)
        self.assertEqual(found["index"], 9)

    def test_ffmpeg_grava_a_tela_com_o_ip_intacto(self):
        ffmpeg = os.path.join(os.path.dirname(__file__), "ffmpeg", "ffmpeg.exe")
        if not os.path.isfile(ffmpeg):
            self.skipTest("sem ffmpeg")
        encoders = usable_encoders(ffmpeg)
        from spartan_live import list_monitors
        monitors = list_monitors()
        monitor = next(item for item in monitors if item["left"] == 0 and item["top"] == 0)
        port = 20000 + (os.getpid() % 15000)
        relay = f"tcp://127.0.0.1:{port}"
        pipe = rf"\\.\pipe\spartan-live-test-{os.getpid()}"
        video = build_command(
            ffmpeg, "gdigrab", encoders[0], 30, monitor, monitors.index(monitor),
            "rtmp://203.0.113.10/diag", True, relay=relay,
        )
        mux = build_mux_command(ffmpeg, pipe, relay, 0.0, "rtmp://203.0.113.10/diag")
        self.assertIn("203.0.113.10", mux[-1])
        mux = mux[:-1] + ["-t", "1", "-f", "null", "-"]
        live = LiveAudio("", "")
        video_proc = None
        mux_proc = None
        try:
            live.open_pipe(pipe)
            video_proc = subprocess.Popen(
                video, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            )
            clock = {}

            def watch():
                for line in video_proc.stderr:
                    found = video_clock(line)
                    if found is not None and "t" not in clock:
                        clock["t"] = found

            threading.Thread(target=watch, daemon=True).start()
            threading.Thread(target=video_proc.stdout.read, daemon=True).start()
            deadline = time.time() + 8
            while "t" not in clock and time.time() < deadline:
                if video_proc.poll() is not None:
                    break
                time.sleep(0.05)
            self.assertIn("t", clock)
            started_at = time.perf_counter()
            live.attach(lambda: time.perf_counter() - started_at)
            mux_proc = subprocess.Popen(
                mux, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True,
            )
            _out, err = mux_proc.communicate(timeout=20)
        finally:
            live.detach()
            for proc in (mux_proc, video_proc):
                if proc is None:
                    continue
                if proc.poll() is None:
                    proc.kill()
                    try:
                        proc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        pass
                # Fecha os pipes na mão: deixar para o coletor de lixo gera
                # ResourceWarning no fim do teste.
                for stream in (proc.stdout, proc.stderr):
                    if stream is not None:
                        stream.close()
        self.assertEqual(mux_proc.returncode, 0, err[-800:])
        self.assertNotIn("Invalid argument", err)
        self.assertNotIn("Invalid audio channels", err)

    def test_media_com_microfone_abre(self):
        playback, capture = list_sound_devices()
        media = next((name for name in playback if "Sonar - Media" in name), "")
        mic = next((name for name in capture if "Sonar - Microphone" in name), "")
        if not media or not mic:
            self.skipTest("este PC não tem o Sonar")
        live = LiveAudio(media, mic)
        try:
            run_with_timeout(live.start, 5)
        except TimeoutError:
            live.close()
            self.fail("Media com microfone passou de 5 segundos")
        except Exception as error:
            live.close()
            self.fail(str(error))
        time.sleep(0.4)
        with live.lock:
            size = len(live.buf)
        live.close()
        self.assertGreater(size, 0)

    def test_som_padrao_do_windows_abre(self):
        name = system_default_playback()
        if not name:
            self.skipTest("este PC não tem loopback WASAPI")
        live = LiveAudio(name, "")
        try:
            run_with_timeout(live.start, 5)
        except TimeoutError:
            live.close()
            self.fail("a abertura do som passou de 5 segundos")
        time.sleep(0.5)
        with live.lock:
            size = len(live.buf)
        live.close()
        self.assertGreater(size, 0)

    def _hide_settings(self):
        """config.json de mentira: os testes da conta nao mexem no config real."""
        import shutil

        import spartan_live

        folder = tempfile.mkdtemp(prefix="spartan-config-")
        path = os.path.join(folder, "config.json")
        original = spartan_live.settings_path
        spartan_live.settings_path = lambda: path
        self.addCleanup(shutil.rmtree, folder, True)
        self.addCleanup(setattr, spartan_live, "settings_path", original)
        return path

    def test_botao_transmitir_cabe_na_janela(self):
        from PySide6.QtCore import QPoint, Qt
        from spartan_live import DEFAULT_HEIGHT, DEFAULT_WIDTH

        app = App()
        try:
            app.geometry(f"{DEFAULT_WIDTH}x{DEFAULT_HEIGHT}+-2400+-2400")
            app.update_idletasks()
            app.update()
            bottom = app.button.winfo_y() + app.button.winfo_height()
            self.assertGreater(app.button.winfo_height(), 30)
            self.assertGreater(app.content.winfo_reqheight(), 0)
            self.assertLessEqual(bottom, app.content.winfo_height())
            self.assertLessEqual(
                app.button.mapTo(app, QPoint(0, app.button.height())).y(),
                app.scroll_area.viewport().mapTo(app, QPoint(0, app.scroll_area.viewport().height())).y(),
            )
            self.assertTrue(app.version_label.alignment() & Qt.AlignmentFlag.AlignHCenter)
            self.assertLess(
                app.button.mapTo(app, QPoint(0, app.button.height())).y(),
                app.version_label.mapTo(app, QPoint(0, 0)).y(),
            )
            self.assertGreaterEqual(
                app.version_label.mapTo(app, QPoint(0, 0)).y(),
                app.scroll_area.viewport().mapTo(app, QPoint(0, app.scroll_area.viewport().height())).y(),
            )
            self.assertLess(app.windows_check.winfo_y() + app.windows_check.winfo_height(), app.button.winfo_y())
            self.assertEqual(app.button.label, "Transmitir")
            self.assertFalse(app.v_scroll.winfo_ismapped())
            self.assertFalse(app.h_scroll.winfo_ismapped())
            self.assertIn("480p30", app.quality_buttons)
            self.assertEqual(app.quality_buttons["480p30"].label, "480p 30")
            b480 = app.quality_buttons["480p30"]
            b1080_60 = app.quality_buttons["1080p60"]
            b720_60 = app.quality_buttons["720p60"]
            b720_30 = app.quality_buttons["720p30"]
            self.assertGreater(b720_60.winfo_y(), b1080_60.winfo_y() + b1080_60.winfo_height() - 1)
            self.assertGreater(b480.winfo_y(), b720_60.winfo_y())
            self.assertGreaterEqual(b480.winfo_width(), b720_60.winfo_width() + b720_30.winfo_width())
            self.assertTrue(hasattr(app, "share_temp_check"))
            self.assertTrue(hasattr(app, "share_perm_check"))
            self.assertFalse(app.share_temp_check.isChecked())
            self.assertFalse(app.share_perm_check.isChecked())
            self.assertTrue(hasattr(app, "audience_button"))
            self.assertEqual(app.audience_button.label, "Espectadores")
            self.assertTrue(hasattr(app, "replay_check"))
            self.assertFalse(app.replay_check.isChecked())
            self.assertTrue(hasattr(app, "site_check"))
            self.assertEqual(app.site_check.text(), "Página")
            self.assertTrue(app.site_check.isChecked())
            self.assertTrue(hasattr(app, "restream_check"))
            self.assertEqual(app.restream_check.text(), "Restreamer")
            self.assertFalse(app.restream_check.isChecked())
            self.assertTrue(hasattr(app, "restream_entry"))
            self.assertLess(
                app.site_check.winfo_y() + app.site_check.winfo_height() - 1,
                app.restream_check.winfo_y(),
            )
            app.site_check.setChecked(False)
            app.replay_check.setChecked(True)
            app.update()
            self.assertEqual(app.button.label, "Guardar")
            app.restream_entry.setText("rtmp://192.168.1.10:1936/live/x.stream")
            app.update()
            self.assertTrue(app.restream_check.isChecked())
            self.assertEqual(app.button.label, "Transmitir")
            app.restream_check.setChecked(False)
            app.update()
            self.assertEqual(app.button.label, "Guardar")
            app.restream_entry.setText("")
            app.update()
            self.assertEqual(app.button.label, "Guardar")
            app.site_check.setChecked(True)
            app.replay_check.setChecked(False)
            app.update()
            self.assertEqual(app.button.label, "Transmitir")
            sent = []

            def capture(host, nick, user, password, guests_temp, guests_perm):
                sent.append((bool(guests_temp), bool(guests_perm)))
                return True

            app.running = True
            app.stopping = False
            app.live_nick = "ana"
            app.live_host = "192.168.1.10"
            app._live_account = ("ana", "segredo")
            with mock.patch("spartan_live.post_share", side_effect=capture):
                app.share_perm_check.setChecked(True)
                app.update_idletasks()
                time.sleep(0.05)
                self.assertEqual(app._share_flags(), (False, True))
                self.assertIn((False, True), sent)
                sent.clear()
                app.share_temp_check.setChecked(True)
                app.update_idletasks()
                time.sleep(0.05)
                self.assertEqual(app._share_flags(), (True, True))
                self.assertIn((True, True), sent)
                sent.clear()
                app.share_perm_check.setChecked(False)
                app.update_idletasks()
                time.sleep(0.05)
                self.assertEqual(app._share_flags(), (True, False))
                self.assertIn((True, False), sent)
        finally:
            app.destroy()

    def test_qualidade_480p30_usa_bitrate_baixo(self):
        self.assertEqual(parse_quality("480p30", 30), ("480p30", "480p 30", 854, 480, 30))
        args = encoder_args("libx264", 30, 480)
        self.assertIn("1500k", args)
        self.assertIn("3000k", args)
        self.assertIn("ultrafast", args)

    def test_janela_encolhida_mostra_barras_independentes_sem_esmagar_conteudo(self):
        from spartan_live import DEFAULT_HEIGHT, DEFAULT_WIDTH

        self.assertEqual(scroll_bars_needed(560, 720, 558, 676), (False, False))
        self.assertEqual(scroll_bars_needed(560, 400, 558, 676), (False, True))
        self.assertEqual(scroll_bars_needed(350, 720, 558, 676), (True, False))
        self.assertEqual(scroll_bars_needed(300, 300, 558, 676), (True, True))
        self.assertEqual(resize_hit_test(2, 2, 560, 720), 13)
        self.assertEqual(resize_hit_test(558, 718, 560, 720), 17)
        self.assertEqual(resize_hit_test(280, 360, 560, 720), 0)
        app = App()
        try:
            app.geometry("300x300+-2400+-2400")
            app.update_idletasks()
            app.update()
            self.assertTrue(app.v_scroll.winfo_ismapped())
            self.assertTrue(app.h_scroll.winfo_ismapped())
            self.assertGreaterEqual(app.content.winfo_width(), DEFAULT_WIDTH - 12)
            vbar = app.scroll_area.verticalScrollBar()
            hbar = app.scroll_area.horizontalScrollBar()
            self.assertEqual(vbar.value(), 0)
            self.assertEqual(hbar.value(), 0)
            from PySide6.QtCore import QPoint, QPointF, Qt
            from PySide6.QtGui import QWheelEvent
            ev_down = QWheelEvent(
                QPointF(100, 100), QPointF(100, 100), QPoint(0, 0), QPoint(0, -120),
                Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier, Qt.ScrollPhase.NoScrollPhase, False,
            )
            app.scroll_area.wheelEvent(ev_down)
            self.assertGreater(vbar.value(), 0)
            self.assertEqual(hbar.value(), 0)
            ev_shift = QWheelEvent(
                QPointF(100, 100), QPointF(100, 100), QPoint(0, 0), QPoint(0, -120),
                Qt.MouseButton.NoButton, Qt.KeyboardModifier.ShiftModifier, Qt.ScrollPhase.NoScrollPhase, False,
            )
            app.scroll_area.wheelEvent(ev_shift)
            self.assertGreater(hbar.value(), 0)
            app.geometry(f"{DEFAULT_WIDTH + 20}x400+-2400+-2400")
            app.update_idletasks()
            app.update()
            self.assertTrue(app.v_scroll.winfo_ismapped())
            self.assertFalse(app.h_scroll.winfo_ismapped())
            app.geometry(f"350x{DEFAULT_HEIGHT + 40}+-2400+-2400")
            app.update_idletasks()
            app.update()
            self.assertFalse(app.v_scroll.winfo_ismapped())
            self.assertTrue(app.h_scroll.winfo_ismapped())
            app.geometry(f"{DEFAULT_WIDTH}x{DEFAULT_HEIGHT}+-2400+-2400")
            app.update_idletasks()
            app.update()
            self.assertFalse(app.v_scroll.winfo_ismapped())
            self.assertFalse(app.h_scroll.winfo_ismapped())
            app.geometry("560x720+-2400+-2400")
            app.update_idletasks()
            app.update()
            self.assertTrue(app.v_scroll.winfo_ismapped())
            b1080 = app.quality_buttons["1080p60"]
            b720 = app.quality_buttons["720p60"]
            self.assertGreater(b720.winfo_y(), b1080.winfo_y() + b1080.winfo_height() - 1)
        finally:
            app.destroy()

    def test_queda_do_video_no_jogo_nao_espera_5s_nem_manda_switch(self):
        class FakeProc:
            def __init__(self, code=None):
                self.code = code
                self.args = ["ffmpeg"]

            def poll(self):
                return self.code

            def wait(self, timeout=None):
                if self.code is None:
                    raise subprocess.TimeoutExpired(self.args, timeout)
                return self.code

        dummy = type("Dummy", (), {})()
        dummy.stopping = False
        dummy._switch_to = None
        dummy._switch_ready = False
        dummy._frame_seen = 120
        dummy._frame_at = time.perf_counter()
        dummy.video_proc = FakeProc(code=1)
        mux = FakeProc(code=None)
        killed = []
        dummy._kill_ffmpeg = lambda: (killed.append(True), setattr(mux, "code", 0))
        started = time.perf_counter()
        App._wait_proc(dummy, mux)
        elapsed = time.perf_counter() - started
        self.assertTrue(killed)
        self.assertLess(elapsed, 0.5)

    def test_volume_medidor_maximizar_e_aviso_de_rede(self):
        self.assertEqual(clamp_gain(-10), 0)
        self.assertEqual(clamp_gain(103), 105)
        self.assertEqual(clamp_gain(180), 150)
        mons = [{"left": 0, "top": 0, "width": 1920, "height": 1080}]
        self.assertIsNone(valid_saved_geom("560x720+-2400+-2400", mons))
        self.assertIsNone(valid_saved_geom("560x720+100+100", mons))
        self.assertIsNone(valid_saved_geom("580x760+100+100", mons))
        self.assertEqual(valid_saved_geom("580x840+100+100", mons), "580x840+100+100")
        self.assertIsNone(valid_saved_geom("500x700+100+100", mons))
        self.assertAlmostEqual(progress_speed("speed=0.82x"), 0.82)
        self.assertIsNone(progress_speed("speed=N/A"))
        streak = 0
        for s in (0.80, 0.85, 0.79, 1.01, 0.82):
            streak = network_slow_streak(streak, s)
        self.assertEqual(streak, 1)
        stereo = np.array([[0.5, -0.25]], np.float32)
        self.assertGreater(peak_level(stereo), 0.5)
        live = LiveAudio("pc", "mic", pc_gain=1.2, mic_gain=0.5)
        self.assertAlmostEqual(live.pc_gain, 1.2, places=2)
        self.assertAlmostEqual(live.mic_gain, 0.5, places=2)
        live.set_gains(pc_gain=0.8, mic_gain=1.4, mic_muted=True)
        self.assertAlmostEqual(live.pc_gain, 0.8, places=2)
        self.assertAlmostEqual(live.mic_gain, 1.4, places=2)
        self.assertTrue(live.mic_muted)
        app = App()
        try:
            app.geometry("560x720+-2400+-2400")
            app.update_idletasks()
            app.update()
            self.assertIsNotNone(getattr(app, "max_button", None))
            self.assertIsNotNone(getattr(app, "pc_meter", None))
            self.assertIsNotNone(getattr(app, "mic_meter", None))
            app._toggle_maximize()
            app.update_idletasks()
            self.assertTrue(app._maximized)
            self.assertEqual(app.max_button.cget("text"), "❐")
            app._toggle_maximize()
            app.update_idletasks()
            self.assertFalse(app._maximized)
            self.assertEqual(app.max_button.cget("text"), "□")
            self.assertEqual(app.pc_meter.zero_btn.cget("text"), "0%")
            self.assertEqual(app.pc_meter.hundred_btn.cget("text"), "100%")
            app.pc_meter._set_exact(0)
            self.assertEqual(app.pc_volume.get(), 0)
            app.pc_meter._set_exact(100)
            self.assertEqual(app.pc_volume.get(), 100)
            ev_up = type("Ev", (), {"delta": 120})()
            ev_dn = type("Ev", (), {"delta": -120})()
            app.pc_meter._wheel(ev_up)
            self.assertEqual(app.pc_volume.get(), 105)
            app.pc_meter._wheel(ev_dn)
            self.assertEqual(app.pc_volume.get(), 100)
            app.running = True
            app.stopping = False
            app._live_quality = "1080p60"
            announced = []
            app._announce_switch = lambda ticket, kind="screen": announced.append((ticket, kind))
            app.quality.set("720p30")
            self.assertEqual(app._switch_quality, "720p30")
            self.assertIn("Trocando a qualidade para 720p 30", app.status.cget("text"))
            self.assertEqual(app._consume_quality_switch()[0], "720p30")
            self.assertIsNone(app._switch_quality)
        finally:
            app.destroy()

    def test_janelas_e_jogos_sem_borda_amarela_e_som_isolado_por_pid(self):
        win = {
            "kind": "window",
            "hwnd": 123456,
            "pid": os.getpid(),
            "exe": "EldenRing.exe",
            "title": "ELDEN RING™",
            "left": 0,
            "top": 0,
            "width": 1920,
            "height": 1080,
            "video_pipe": r"\\.\pipe\spartan-vid-test",
        }
        self.assertEqual(window_label(win), "Janela: ELDEN RING™ (EldenRing.exe)")
        self.assertEqual(monitor_label(2, win), "Janela: ELDEN RING™ (EldenRing.exe)")
        self.assertEqual(fit_aspect_box(1920, 1080, 1280, 720), (0, 0, 1280, 720))
        ox, oy, fw, fh = fit_aspect_box(800, 600, 1920, 1080)
        self.assertEqual(fh, 1080)
        self.assertEqual(fw, 1440)
        self.assertEqual((ox, oy), (240, 0))

        cmd = build_command(
            "ffmpeg.exe", "window", "h264_nvenc", 60, win, 2,
            "rtmp://servidor/nick", True, 1920, 1080, "tcp://127.0.0.1:21000",
        )
        self.assertIn("rawvideo", cmd)
        self.assertIn("bgra", cmd)
        self.assertIn(r"\\.\pipe\spartan-vid-test", cmd)
        self.assertIn("-use_wallclock_as_timestamps", cmd)
        self.assertEqual(cmd[cmd.index("-filter:v") + 1], "format=yuv420p")

        found_wins = list_windows()
        self.assertIsInstance(found_wins, list)
        for item in found_wins:
            self.assertEqual(item.get("kind"), "window")
            self.assertNotEqual(item.get("pid"), os.getpid())
            self.assertNotEqual(item.get("exe", "").lower(), "spartanlive.exe")

        # Test WASAPI Process Loopback isolation on current process PID
        pls = ProcessLoopbackStream(os.getpid())
        try:
            chunk = pls.read(960)
            self.assertGreaterEqual(len(chunk), 960 * 8)
        finally:
            pls.close()

        # Test LiveAudio with pid:<PID>
        live = LiveAudio(f"pid:{os.getpid()}", "")
        try:
            run_with_timeout(live.start, 5)
            time.sleep(0.15)
        finally:
            live.close()

        # Test UI integration: refresh button, auto window audio selection, and borderless WGC check
        app = App()
        try:
            app.geometry("560x720+-2400+-2400")
            app.update_idletasks()
            self.assertIsNotNone(getattr(app, "refresh_btn", None))
            self.assertIn(WINDOW_AUDIO_LABEL, app.pc_by_label)
            self.assertEqual(app.pc_by_label[WINDOW_AUDIO_LABEL], WINDOW_AUDIO_TOKEN)
            app.monitors = [
                {"left": 0, "top": 0, "width": 1920, "height": 1080, "output": 0},
                win,
            ]
            app.monitor_labels = [monitor_label(i, m) for i, m in enumerate(app.monitors)]
            app.monitor_choice_widget.set_labels(app.monitor_labels)
            app.pc_choice.set(next((lbl for lbl in app.pc_by_label if lbl != WINDOW_AUDIO_LABEL and not str(app.pc_by_label[lbl]).startswith("exe:")), "Sem som do PC"))
            kept = app.pc_choice.get()
            app.monitor_choice.set(app.monitor_labels[1])
            self.assertEqual(app.pc_choice.get(), kept)
            app.pc_choice.set(WINDOW_AUDIO_LABEL)
            self.assertEqual(app.effective_pc_audio(), f"pid:{os.getpid()}")
            app.monitor_choice.set(app.monitor_labels[0])
            self.assertEqual(app.pc_choice.get(), WINDOW_AUDIO_LABEL)

            if found_wins:
                grabber = _WGCWindowGrabber(found_wins[0]["hwnd"])
                try:
                    if grabber.open():
                        self.assertTrue(grabber.borderless_ok)
                finally:
                    grabber.close()
                state, probe_seconds = probe_window_printwindow(found_wins[0]["hwnd"])
                self.assertIn(state, ("ok", "preto", "falhou", "travou"))
                self.assertGreaterEqual(probe_seconds, 0.0)
                ffmpeg = os.path.join(os.path.dirname(__file__), "ffmpeg", "ffmpeg.exe")
                if os.path.isfile(ffmpeg):
                    vpipe = rf"\\.\pipe\spartan-vid-e2e-{os.getpid()}"
                    feeder = WindowVideoFeeder(found_wins[0]["hwnd"], vpipe, 640, 360, 30)
                    feeder.open_pipe()
                    try:
                        win_mon = dict(found_wins[0], video_pipe=vpipe)
                        vcmd = build_command(
                            ffmpeg, "window", "libx264", 30, win_mon, 0,
                            "rtmp://203.0.113.10/diag", False, 640, 360,
                        )
                        vcmd = vcmd[:-3] + ["-t", "0.4", "-f", "null", "-"]
                        proc = subprocess.Popen(
                            vcmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                        )
                        try:
                            _out, err = proc.communicate(timeout=10)
                        finally:
                            for stream in (proc.stdout, proc.stderr):
                                if stream is not None:
                                    stream.close()
                        self.assertEqual(proc.returncode, 0, err[-600:])
                    finally:
                        feeder.close()

            from spartan_live import split_and_filter_targets, capture_target_preview_bgra
            grouped_all = split_and_filter_targets(app.monitors, "")
            self.assertEqual(len(grouped_all["screens"]), 1)
            self.assertEqual(len(grouped_all["windows"]), 1)
            grouped_filtered = split_and_filter_targets(app.monitors, "elden")
            self.assertEqual(len(grouped_filtered["screens"]), 0)
            self.assertEqual(len(grouped_filtered["windows"]), 1)
            tw, th, raw = capture_target_preview_bgra(app.monitors[0], 208, 117)
            self.assertEqual((tw, th, len(raw)), (208, 116, 208 * 116 * 4))

            app.monitor_choice_widget.before_open = None
            app.monitor_choice_widget.open_menu()
            popup = app.monitor_choice_widget.popup
            self.assertIsNotNone(popup)
            self.assertEqual(len(popup.cards), 2)
            popup.search_input.setText("elden")
            self.assertEqual(len(popup.cards), 1)
            popup.cards[0].on_pick(popup.cards[0].entry["label"])
            self.assertEqual(app.monitor_choice.get(), app.monitor_labels[1])
            self.assertIsNone(app.monitor_choice_widget.popup)

            from spartan_live import (
                process_is_running, replacement_is_stable, replacement_window,
                window_gone_action, window_presence,
            )
            old = {"kind": "window", "hwnd": 10, "pid": 50, "exe": "game.exe", "title": "Menu"}
            sibling = {"kind": "window", "hwnd": 11, "pid": 50, "exe": "game.exe", "title": "Chat"}
            born = {"kind": "window", "hwnd": 12, "pid": 50, "exe": "game.exe", "title": "Game"}
            other = {"kind": "window", "hwnd": 13, "pid": 80, "exe": "chrome.exe", "title": "Web"}
            self.assertEqual(window_presence(True, False), "open")
            self.assertEqual(window_presence(True, True), "minimized")
            self.assertEqual(window_presence(False, False), "gone")
            self.assertIsNone(replacement_window([10, 11], [sibling, other], 10, 50, "game.exe"))
            followed = replacement_window([10, 11], [sibling, born], 10, 50, "game.exe")
            self.assertEqual(followed["hwnd"], 12)
            self.assertIsNone(replacement_window([10], [born, dict(born, hwnd=14, title="Outra")], 10, 50, "game.exe"))
            self.assertEqual(window_gone_action(0.4, None, True), "wait")
            self.assertEqual(window_gone_action(30.0, None, True), "wait")
            self.assertEqual(window_gone_action(2.0, None, False), "prompt")
            self.assertEqual(window_gone_action(0.2, born, True, stable=False), "wait")
            self.assertEqual(window_gone_action(30.0, born, True, stable=True), "follow")
            self.assertEqual(window_gone_action(30.0, born, True, prompted=True, stable=True), "wait")
            self.assertEqual(window_gone_action(3.0, born, False, stable=True), "prompt")
            stable, hwnd, since = replacement_is_stable(0, 0.0, 12, 10.0)
            self.assertEqual((stable, hwnd), (False, 12))
            stable, hwnd, since = replacement_is_stable(hwnd, since, 12, 10.6)
            self.assertTrue(stable)
            self.assertTrue(process_is_running(os.getpid()))
            self.assertFalse(process_is_running(0))
        finally:
            app.destroy()

    def test_borda_amarela_so_sai_do_windows_11_e_o_plano_segue_a_config(self):
        self.assertFalse(borderless_capture_supported(19044))
        self.assertFalse(borderless_capture_supported(19045))
        self.assertTrue(borderless_capture_supported(20348))
        self.assertTrue(borderless_capture_supported(22000))
        self.assertTrue(borderless_capture_supported(26200))
        self.assertEqual(border_mode_from_setting("sem_borda"), BORDER_MODE_BORDERLESS)
        self.assertEqual(border_mode_from_setting("sem-borda"), BORDER_MODE_BORDERLESS)
        self.assertEqual(border_mode_from_setting("desempenho"), BORDER_MODE_PERFORMANCE)
        self.assertEqual(border_mode_from_setting("auto"), BORDER_MODE_AUTO)
        self.assertEqual(border_mode_from_setting(None), BORDER_MODE_AUTO)
        self.assertEqual(border_mode_from_setting("qualquer"), BORDER_MODE_AUTO)
        # Windows 10 sem memória: prova o PrintWindow. Com a API da borda: WGC direto.
        self.assertEqual(window_capture_plan(BORDER_MODE_AUTO, "", False), "probe")
        self.assertEqual(window_capture_plan(BORDER_MODE_AUTO, "", True), "wgc")
        self.assertEqual(window_capture_plan(BORDER_MODE_AUTO, "printwindow", False), "printwindow")
        self.assertEqual(window_capture_plan(BORDER_MODE_AUTO, "wgc", False), "wgc")
        self.assertEqual(window_capture_plan(BORDER_MODE_BORDERLESS, "wgc", True), "printwindow")
        self.assertEqual(window_capture_plan(BORDER_MODE_PERFORMANCE, "printwindow", False), "wgc")
        # Prova: rápido e com imagem = sem borda; devagar, preto ou travado = WGC.
        self.assertEqual(probe_verdict("ok", 0.004, 30), "printwindow")
        self.assertEqual(probe_verdict("ok", 0.02, 60), "printwindow")
        self.assertEqual(probe_verdict("ok", 0.20, 30), "wgc")
        self.assertEqual(probe_verdict("preto", 0.01, 30), "wgc")
        self.assertEqual(probe_verdict("falhou", 0.01, 30), "wgc")
        self.assertEqual(probe_verdict("travou", 1.2, 30), "wgc")

    def test_printwindow_precisa_segurar_o_fps_da_live(self):
        # Sem folga nenhuma: 120 quadros em 2 s é o 60 fps pedido.
        self.assertFalse(capture_rate_poor(120, 2.0, 60))
        # Até 20% abaixo do pedido ainda passa (o encoder compensa).
        self.assertFalse(capture_rate_poor(100, 2.0, 60))
        self.assertFalse(capture_rate_poor(50, 1.0, 30))
        # Fullhd que só entrega ~40 fps (o caso medido com StretchBlt HALFTONE).
        self.assertTrue(capture_rate_poor(80, 2.0, 60))
        self.assertTrue(capture_rate_poor(40, 1.0, 60))
        self.assertTrue(capture_rate_poor(10, 1.0, 30))
        self.assertTrue(capture_rate_poor(0, 2.0, 60))
        # Sem tempo medido não há veredito.
        self.assertFalse(capture_rate_poor(10, 0.0, 60))

    def test_captura_da_janela_escolhe_sem_borda_e_lembra_o_que_deu_certo(self):
        lembrado = []

        def remember(exe, value):
            lembrado.append((exe, value))

        pipe = r"\\.\pipe\spartan-vid-teste"

        def feeder(exe, **kwargs):
            return WindowVideoFeeder(
                1234, pipe, 640, 360, 30, pid=9, exe=exe, remember_border=remember, **kwargs
            )

        with mock.patch("spartan_live.borderless_capture_supported", return_value=False):
            with mock.patch("spartan_live.probe_window_printwindow", return_value=("ok", 0.004)):
                rapido = feeder("EldenRing.exe")
                self.assertEqual(rapido._capture_choice(), ("printwindow", "prova=ok 4.0ms/q"))
                self.assertEqual(lembrado, [("eldenring.exe", "printwindow")])
                self.assertEqual(rapido.border_memory["eldenring.exe"], "printwindow")
                # A memória do programa pula a prova na transmissão seguinte.
                de_novo = feeder("EldenRing.exe", border_memory=rapido.border_memory)
                self.assertEqual(de_novo._capture_choice(), ("printwindow", "lembrado"))
            with mock.patch("spartan_live.probe_window_printwindow", return_value=("travou", 1.2)):
                travado = feeder("Corepunk.exe")
                self.assertEqual(travado._capture_choice(), ("wgc", "prova=travou 1.20s"))
                self.assertEqual(travado.border_memory["corepunk.exe"], "wgc")
            with mock.patch("spartan_live.probe_window_printwindow", return_value=("falhou", 0.01)):
                self.assertEqual(feeder("Bf6.exe")._capture_choice()[0], "wgc")
            with mock.patch("spartan_live.probe_window_printwindow", return_value=("preto", 0.02)):
                preto = feeder("Lento.exe")
                self.assertEqual(preto._capture_choice(), ("wgc", "prova=preto 20.0ms/q"))
                # Carregando a tela: não memoriza, a próxima transmissão prova de novo.
                self.assertNotIn("lento.exe", preto.border_memory)
        with mock.patch("spartan_live.probe_window_printwindow", return_value=("ok", 0.004)):
            escolhido = feeder("EldenRing.exe", border_mode=BORDER_MODE_BORDERLESS)
            self.assertEqual(escolhido._capture_choice(), ("printwindow", "escolha"))
        with mock.patch("spartan_live.probe_window_printwindow", return_value=("travou", 1.2)):
            # Nem com a caixa marcada o programa deixa a transmissão enganchar no PrintWindow.
            teimoso = feeder("Corepunk.exe", border_mode=BORDER_MODE_BORDERLESS)
            self.assertEqual(teimoso._capture_choice(), ("wgc", "prova=travou 1.20s"))
            self.assertEqual(teimoso.border_memory["corepunk.exe"], "wgc")
        desempenho = feeder("EldenRing.exe", border_mode=BORDER_MODE_PERFORMANCE)
        self.assertEqual(desempenho._capture_choice(), ("wgc", "escolha"))

    def test_botao_da_borda_amarela_aparece_so_em_janela_e_fica_salvo(self):
        import json

        path = self._hide_settings()
        app = App()
        try:
            app.geometry("560x720+-2400+-2400")
            app.update()
            self.assertTrue(hasattr(app, "border_check"))
            self.assertEqual(app.border_check.text(), "Sem a borda amarela")
            self.assertFalse(app.border_check.isChecked())
            app.monitors = [dict(item) for item in app.base_monitors]
            app.monitors.append({
                "kind": "window", "hwnd": 123456, "pid": 4321, "exe": "EldenRing.exe",
                "title": "ELDEN RING", "left": 0, "top": 0, "width": 1920, "height": 1080,
            })
            app.monitor_labels = [monitor_label(i, m) for i, m in enumerate(app.monitors)]
            app.monitor_choice_widget.set_labels(app.monitor_labels)
            app.monitor_choice.set(app.monitor_labels[0])
            app.update()
            self.assertTrue(app.border_row.isHidden())
            self.assertEqual(app._border_mode_setting(), BORDER_MODE_AUTO)
            app.monitor_choice.set(app.monitor_labels[-1])
            app.update()
            self.assertFalse(app.border_row.isHidden())
            app.border_check.setChecked(True)
            app.update()
            self.assertEqual(app._border_mode_setting(), BORDER_MODE_BORDERLESS)
            with open(path, encoding="utf-8") as handle:
                self.assertEqual(json.load(handle)["borda"], BORDER_MODE_BORDERLESS)
            app._remember_border("EldenRing.exe", "printwindow")
            app._save_border_settings()
            self.assertEqual(app._border_memory, {"eldenring.exe": "printwindow"})
            with open(path, encoding="utf-8") as handle:
                self.assertEqual(json.load(handle)["borda_exes"], {"eldenring.exe": "printwindow"})
            app.border_check.setChecked(False)
            app.update()
            self.assertEqual(app._border_mode_setting(), BORDER_MODE_AUTO)
            app.monitor_choice.set(app.monitor_labels[0])
            app.update()
            self.assertTrue(app.border_row.isHidden())
        finally:
            app.destroy()

    def test_cartao_de_espera_e_clique_na_janela_nova_do_mesmo_lugar(self):
        from spartan_live import cover_source_box, load_fallback_bgra, same_live_target, target_identity
        self.assertEqual(cover_source_box(1920, 1080, 1280, 720), (0, 0, 1920, 1080))
        self.assertEqual(cover_source_box(2000, 1000, 1000, 1000), (500, 0, 1000, 1000))
        screen = {"left": 0, "top": 0, "width": 1920, "height": 1080}
        old = {"kind": "window", "hwnd": 10}
        born = {"kind": "window", "hwnd": 12}
        monitors = [screen, born]
        self.assertTrue(same_live_target(1, 1, target_identity(old), [screen, old]))
        self.assertFalse(same_live_target(1, 1, target_identity(old), monitors))
        self.assertFalse(same_live_target(0, 1, target_identity(old), monitors))
        frame = load_fallback_bgra(320, 180)
        self.assertEqual(len(frame), 320 * 180 * 4)
        self.assertEqual(frame[3], 255)

    def test_som_de_programa_e_quadro_preto(self):
        from spartan_live import (
            chosen_pc_audio, frame_looks_blank, group_sound_sources, process_is_elevated, resolve_program_pid,
        )
        black = bytes(32 * 18 * 4)
        self.assertTrue(frame_looks_blank(black, 32, 18))
        bright = bytearray(black)
        x = (32 * 1) // 13
        y = (18 * 1) // 13
        bright[(y * 32 + x) * 4] = 200
        self.assertFalse(frame_looks_blank(bytes(bright), 32, 18))
        windows = [
            {"kind": "window", "pid": 10, "exe": "firefox.exe", "title": "Mozilla Firefox"},
            {"kind": "window", "pid": 10, "exe": "firefox.exe", "title": "Outra aba"},
            {"kind": "window", "pid": 11, "exe": "msedge.exe", "title": "Edge"},
        ]
        devices, programs = group_sound_sources(["Speakers [Loopback]"], windows, "")
        self.assertEqual(devices[0]["label"], "Sem som do PC")
        self.assertEqual(devices[2]["label"], "Speakers")
        self.assertEqual(len(programs), 2)
        _devices, programs = group_sound_sources(["Speakers [Loopback]"], windows, "firefox")
        self.assertEqual(len(programs), 1)
        self.assertEqual(programs[0]["token"], "exe:firefox.exe")
        alive = lambda pid: pid == 10
        self.assertEqual(resolve_program_pid("firefox.exe", windows, 10, alive), 10)
        self.assertEqual(resolve_program_pid("firefox.exe", windows, 99, alive), 10)
        self.assertEqual(resolve_program_pid("firefox.exe", windows, 99, lambda pid: False), 0)
        self.assertEqual(chosen_pc_audio("exe:firefox.exe", ["Speakers"], "Speakers"), "exe:firefox.exe")
        self.assertIsInstance(process_is_elevated(), bool)

    def test_senha_guardada_fica_criptografada(self):
        import json

        from spartan_live import SECRET_PREFIX, protect_secret, stored_secret, unprotect_secret

        blob = protect_secret("senha-da-ana")
        self.assertTrue(blob.startswith(SECRET_PREFIX))
        self.assertNotIn("senha-da-ana", blob)
        self.assertEqual(unprotect_secret(blob), "senha-da-ana")
        self.assertEqual(protect_secret(""), "")
        self.assertEqual(unprotect_secret(""), "")
        self.assertEqual(unprotect_secret("texto puro"), "")
        self.assertEqual(unprotect_secret(SECRET_PREFIX + "nao-e-base64"), "")
        self.assertEqual(stored_secret({"password": "antiga"}), ("antiga", True))
        self.assertEqual(stored_secret({"password_enc": blob}), ("senha-da-ana", False))
        self.assertEqual(stored_secret({"password_enc": blob, "password": "antiga"}), ("senha-da-ana", True))
        self.assertEqual(stored_secret({"password_enc": SECRET_PREFIX + "ruim", "password": "antiga"}), ("antiga", True))
        self.assertEqual(stored_secret({}), ("", False))
        self.assertEqual(stored_secret(None), ("", False))

        path = self._hide_settings()
        app = App()
        try:
            app.nick.set("ana")
            app.password.set("senha-da-ana")
            app.save_settings()
            with open(path, encoding="utf-8") as handle:
                raw = handle.read()
            saved = json.loads(raw)
            self.assertNotIn("password", saved)
            self.assertNotIn("senha-da-ana", raw)
            self.assertEqual(unprotect_secret(saved["password_enc"]), "senha-da-ana")
        finally:
            app.destroy()

    def test_entrar_esconde_campos_e_sair_traz_de_volta(self):
        import json

        from spartan_live import unprotect_secret

        path = self._hide_settings()
        app = App()
        try:
            app.nick.set("ana")
            app.password.set("senha-da-ana")
            app.host.set("192.168.1.10")
            app.update()
            self.assertFalse(app.account_row.isHidden())
            self.assertTrue(app.account_button.isHidden())
            app._login_done("ok", "admin", False)
            app.update()
            self.assertTrue(app.account_row.isHidden())
            self.assertTrue(app.host_box.isHidden())
            self.assertTrue(app.dest_row.isHidden())
            self.assertFalse(app.account_button.isHidden())
            self.assertEqual(app.account_button.text(), "Conta · ana")
            with open(path, encoding="utf-8") as handle:
                self.assertEqual(unprotect_secret(json.load(handle)["password_enc"]), "senha-da-ana")
            app._toggle_dest_edit()
            app.update()
            self.assertFalse(app.host_box.isHidden())
            self.assertFalse(app.dest_row.isHidden())
            app._toggle_dest_edit()
            app.update()
            self.assertTrue(app.host_box.isHidden())
            app._logout()
            app.update()
            self.assertFalse(app.account_row.isHidden())
            self.assertFalse(app.host_box.isHidden())
            self.assertFalse(app.dest_row.isHidden())
            self.assertTrue(app.account_button.isHidden())
            self.assertEqual(app.password.get(), "")
            with open(path, encoding="utf-8") as handle:
                self.assertEqual(json.load(handle)["password_enc"], "")
        finally:
            app.destroy()

    def test_salas_com_o_mesmo_nome_mostram_o_slug_so_nelas(self):
        self._hide_settings()
        app = App()
        try:
            app._rooms = [
                {"id": "a", "slug": "a", "name": "Sala X"},
                {"id": "b", "slug": "b", "name": "Sala X"},
                {"id": "rpg", "slug": "rpg", "name": "RPG"},
            ]
            self.assertEqual(app._room_label_for(app._rooms[0]), "Sala X · /a")
            self.assertEqual(app._room_label_for(app._rooms[1]), "Sala X · /b")
            self.assertEqual(app._room_label_for(app._rooms[2]), "RPG")
        finally:
            app.destroy()

    def test_parar_envia_a_sala_no_payload(self):
        from spartan_live import notify_stopped

        with mock.patch("spartan_live.notify_publisher") as sent:
            notify_stopped("192.168.1.10", "ana", "ana", "senha", "rpg")
        sent.assert_called_once_with(
            "192.168.1.10", "ana", "ana", "senha", "stop", room="rpg"
        )

    def test_atualizar_salas_usa_a_conta_do_formulario(self):
        self._hide_settings()
        app = App()
        try:
            app.nick.set("ana")
            app.password.set("senha-da-ana")
            app.host.set("192.168.1.10")
            app._account_ok = True
            app._live_account = ("", "")
            app.after = lambda _delay, fn: fn()

            class InlineThread:
                def __init__(self, target=None, daemon=None):
                    self.target = target

                def start(self):
                    self.target()

            rooms = [
                {"id": "principal", "slug": "", "name": "Sala principal"},
                {"id": "rpg", "slug": "rpg", "name": "RPG"},
            ]
            with mock.patch("spartan_live.threading.Thread", InlineThread), \
                    mock.patch("spartan_live.login_account_full", return_value={
                        "state": "ok",
                        "roomAllowed": True,
                        "rooms": rooms,
                        "rtmpsHost": "",
                        "rtmpsPort": 1935,
                    }) as login:
                app._refresh_rooms()
            login.assert_called_once_with("192.168.1.10", "ana", "senha-da-ana")
            self.assertIn("rpg", [room.get("id") for room in app._rooms])
        finally:
            app.destroy()

    def test_publish_token_recusado_devolve_denied(self):
        from spartan_live import fetch_publish_token

        denied = urllib.error.HTTPError("http://192.168.1.10:8097/api/publisher/publish-token", 401, "denied", {}, None)
        with mock.patch("spartan_live.urllib.request.urlopen", side_effect=denied):
            result = fetch_publish_token("192.168.1.10", "ana", "senha", "rpg")
        self.assertEqual(result, {"error": "denied"})

    def test_atualizar_salas_repopula_sem_fechar_o_programa(self):
        self._hide_settings()
        app = App()
        try:
            app.nick.set("ana")
            app.password.set("senha-da-ana")
            app.host.set("192.168.1.10")
            app._account_ok = True
            app._populate_rooms(
                [{"id": "principal", "slug": "", "name": "Sala principal"}],
                "",
            )
            self.assertEqual(len(app._rooms), 1)
            app._refresh_rooms_done({
                "state": "ok",
                "rtmpsHost": "",
                "rtmpsPort": 1936,
                "rooms": [
                    {"id": "principal", "slug": "", "name": "Sala principal"},
                    {"id": "rpg", "slug": "rpg", "name": "RPG"},
                ],
            })
            app.update()
            self.assertEqual(len(app._rooms), 2)
            self.assertIn("rpg", [room.get("id") for room in app._rooms])
            self.assertEqual(app.room_choice.labels[-1], "RPG")
            self.assertEqual(app.room_refresh.text(), "↻")
        finally:
            app.destroy()

    def test_entrar_recusado_mantem_campos(self):
        self._hide_settings()
        app = App()
        try:
            app.nick.set("ana")
            app.password.set("errada")
            app.host.set("192.168.1.10")
            with mock.patch("spartan_live.QMessageBox.critical") as warned:
                app._login_done("auth")
            self.assertTrue(warned.called)
            self.assertFalse(app.account_row.isHidden())
            self.assertFalse(app.host_box.isHidden())
            self.assertFalse(app.dest_row.isHidden())
            self.assertTrue(app.account_button.isHidden())
            with mock.patch("spartan_live.QMessageBox.critical"):
                app._login_done("net")
            self.assertFalse(app.account_row.isHidden())
            self.assertIn("servidor", app.status.cget("text"))
            with mock.patch("spartan_live.QMessageBox.critical"):
                app._login_done("wait")
            self.assertFalse(app.account_row.isHidden())
            self.assertIsNone(app._account_popup)
        finally:
            app.destroy()

    def test_login_account_le_a_resposta_do_site(self):
        import json
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        from spartan_live import login_account

        seen = {"reply": (200, {"ok": True, "role": "admin", "mustChange": False})}

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                size = int(self.headers.get("content-length") or 0)
                seen["path"] = self.path
                seen["body"] = json.loads(self.rfile.read(size).decode("utf-8"))
                code, payload = seen["reply"]
                data = json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_args):
                return

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        url = "http://127.0.0.1:%d/api/login" % server.server_address[1]
        try:
            with mock.patch("spartan_live.notify_targets", return_value=[url]):
                self.assertEqual(login_account("127.0.0.1", "ana", "senha"), ("ok", "admin", False))
                self.assertEqual(seen["path"], "/api/login")
                self.assertEqual(seen["body"], {"user": "ana", "password": "senha"})
                seen["reply"] = (200, {"ok": True, "role": "user", "mustChange": True})
                self.assertEqual(login_account("127.0.0.1", "ana", "senha"), ("ok", "user", True))
                seen["reply"] = (401, {"error": "Nome ou senha nao confere."})
                self.assertEqual(login_account("127.0.0.1", "ana", "errada"), ("auth", "", False))
                seen["reply"] = (429, {"error": "Espere um pouco."})
                self.assertEqual(login_account("127.0.0.1", "ana", "senha"), ("wait", "", False))
                seen["reply"] = (500, {"error": "boom"})
                self.assertEqual(login_account("127.0.0.1", "ana", "senha"), ("net", "", False))
                self.assertEqual(login_account("127.0.0.1", "", ""), ("net", "", False))
        finally:
            server.shutdown()
            server.server_close()

    def test_notify_targets_inclui_login(self):
        self.assertEqual(notify_targets("192.168.1.10", "login"), ["http://192.168.1.10:8097/api/login"])
        self.assertEqual(
            notify_targets("spartanlive.example.com", "login")[0],
            "https://spartanlive.example.com/api/login",
        )
        self.assertEqual(notify_targets("", "login"), [])


if __name__ == "__main__":
    unittest.main()

class VersionAndReplaySnapshotTests(unittest.TestCase):
    def test_versao_unica_e_comparacao(self):
        from spartan_live import FALLBACK_IMAGE, app_version, is_newer_version, version_tuple
        with open(os.path.join(os.path.dirname(__file__), "..", "site", "VERSION"), "r", encoding="utf-8") as handle:
            self.assertEqual(app_version(), handle.read().strip())
        self.assertEqual(version_tuple("1.0.0"), (1, 0, 0))
        self.assertIsNone(version_tuple("abc"))
        self.assertTrue(is_newer_version("1.0.1", "1.0.0"))
        self.assertTrue(is_newer_version("1.1.0", "1.0.9"))
        self.assertFalse(is_newer_version("1.0.0", "1.0.0"))
        self.assertFalse(is_newer_version("0.9.9", "1.0.0"))
        self.assertEqual(FALLBACK_IMAGE, "cade-a-live.jpeg")

    def test_snapshot_do_clipe_nao_muda_quando_o_buffer_sobrescreve(self):
        from spartan_live import remove_replay_snapshot, snapshot_replay_segments
        with tempfile.TemporaryDirectory() as folder:
            first = os.path.join(folder, "seg_001.ts")
            second = os.path.join(folder, "seg_002.ts")
            with open(first, "wb") as handle:
                handle.write(b"conteudo-antigo-1")
            with open(second, "wb") as handle:
                handle.write(b"conteudo-antigo-2")
            snapshot_dir, frozen = snapshot_replay_segments([first, second])
            self.assertTrue(snapshot_dir)
            self.assertEqual([os.path.basename(path) for path in frozen], ["part_000000.ts", "part_000001.ts"])
            with open(first, "wb") as handle:
                handle.write(b"conteudo-novo-do-fim")
            with open(frozen[0], "rb") as handle:
                self.assertEqual(handle.read(), b"conteudo-antigo-1")
            self.assertNotEqual(os.path.dirname(frozen[0]), folder)
            remove_replay_snapshot(snapshot_dir)
            self.assertFalse(os.path.exists(snapshot_dir))
