# -*- coding: utf-8 -*-
"""设备负载检查（菜单启动，在哪个目录跑都行）：开子agent、起重活（认字、渲染、出片）之前查一次电脑还有没有余力
菜单 1 查现在：核心数、CPU 几秒的平均、内存总量和空余、最吃 CPU 的几个进程、结论「可开」或「不可开」
菜单 2 预估：先查现在，再输入新活预计占用（百分比、几核，或重活名），算开了之后大概多少，给结论
别的脚本可以 import：sample() 取数，thread_budget() 给重活算线程上限，verdict() 下结论
Windows、Mac 通用，只用 psutil"""
import sys
import traceback

import psutil

sys.dont_write_bytecode = True
LIMIT = 90                                                    # CPU 平均超过这个百分比就不开；用户正在用电脑时按用户说的数改
SAMPLE_SEC = 10                                               # 取几秒的平均（瞬时值抖动大，一次读数不算数）
TOP_N = 5                                                     # 列最吃 CPU 的几个进程
MEM_MIN_GB = 2.0                                              # 空余内存少于这个数也不开
HEAVY = {'认字': None, '出片': None, '渲染': 4, '抽帧': 1, '混音': 1}   # 重活大概吃几个核心：None = 全部核心（没限线程时）；渲染 = 2 路浏览器 + 各自的 ffmpeg
END_MARK, ERR_MARK = '【结束】', '【出错】'


def sample(seconds=SAMPLE_SEC):
    """量 seconds 秒：返回 {cores, cpu, mem_total_gb, mem_free_gb, top}，cpu 是整机平均百分比，top 是 [(进程名, pid, 占整机百分比)]"""
    cores = psutil.cpu_count(logical=True) or 1
    procs = []
    for p in psutil.process_iter(['pid', 'name']):
        try:
            p.cpu_percent(None)                               # 第一次调用只是起点，下面等够时间再读
            procs.append(p)
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
            continue
    cpu = psutil.cpu_percent(interval=seconds)                # 阻塞 seconds 秒，返回这段时间的整机平均
    top = []
    for p in procs:
        try:
            top.append((p.info['name'] or '?', p.info['pid'], p.cpu_percent(None) / cores))   # 进程值是按单核算的，除以核心数变成占整机的
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
            continue
    top.sort(key=lambda x: x[2], reverse=True)
    vm = psutil.virtual_memory()
    return {'cores': cores, 'cpu': cpu, 'mem_total_gb': vm.total / 1024 ** 3, 'mem_free_gb': vm.available / 1024 ** 3, 'top': top[:TOP_N]}


def thread_budget(cores, cpu, limit=LIMIT):
    """重活能用几个线程：核心数 × 上限 − 现在已占的核心数，最少 1"""
    return max(1, int(cores * limit / 100 - cores * cpu / 100))


def verdict(cpu, mem_free_gb, extra=0.0, limit=LIMIT):
    """(能不能开, 原因)：现在的平均加上预估新增，超过上限不开；内存不够也不开"""
    total = cpu + extra
    if total > limit:
        return False, f'开了之后约 {total:.0f}%，超过上限 {limit}%' if extra else f'现在 {cpu:.0f}%，超过上限 {limit}%'
    if mem_free_gb < MEM_MIN_GB:
        return False, f'空余内存只有 {mem_free_gb:.1f} GB，少于 {MEM_MIN_GB} GB'
    return True, f'开了之后约 {total:.0f}%，上限 {limit}%' if extra else f'现在 {cpu:.0f}%，上限 {limit}%，余量约 {limit - cpu:.0f}%'


def parse_extra(text, cores):
    """预估输入 → 占整机百分比：'30' 或 '30%' 按百分比；'4核' 按核心数；重活名查 HEAVY"""
    s = text.strip().rstrip('%')
    if s.endswith('核'):
        return float(s[:-1]) / cores * 100
    if s in HEAVY:
        n = HEAVY[s]
        return 100.0 if n is None else n / cores * 100
    return float(s)


def show(d):
    print(f"核心数：{d['cores']}")
    print(f"CPU {SAMPLE_SEC} 秒平均：{d['cpu']:.0f}%")
    print(f"内存：总 {d['mem_total_gb']:.1f} GB，空余 {d['mem_free_gb']:.1f} GB")
    print(f'最吃 CPU 的 {TOP_N} 个进程：')
    for name, pid, pct in d['top']:
        print(f'  {name:<28} PID {pid:<7} {pct:.0f}%')
    print(f"重活线程上限：{thread_budget(d['cores'], d['cpu'])}（核心数 × {LIMIT}% 减去现占用）")


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')   # Windows 默认按 GBK 输出，AI 平台按 UTF-8 读会乱码
    print(f'==== 设备负载检查 ====\n1. 查现在（CPU {SAMPLE_SEC} 秒平均、内存、最吃 CPU 的进程，结论可开或不可开）\n'
          f"2. 预估（先查现在，再输入新活预计占用：百分比、几核，或 {'、'.join(HEAVY)}）")
    ch = input('请选择: ').strip()
    if ch not in ('1', '2'):
        raise ValueError('编号无效')
    print(f'量 {SAMPLE_SEC} 秒……')
    d = sample()
    show(d)
    extra = 0.0
    if ch == '2':
        extra = parse_extra(input('新活预计占用: '), d['cores'])
        print(f'预估新增：{extra:.0f}%')
    ok, why = verdict(d['cpu'], d['mem_free_gb'], extra)
    print(f"结论：{'可开' if ok else '不可开'}（{why}）")
    print(END_MARK)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        traceback.print_exc()
        print(f'{ERR_MARK}{e}')
