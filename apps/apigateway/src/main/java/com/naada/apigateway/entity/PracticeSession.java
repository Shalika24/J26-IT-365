package com.naada.apigateway.entity;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Column;
import jakarta.persistence.Table;
import java.time.LocalDateTime;

@Entity
@Table(name = "practice_sessions")
public class PracticeSession {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private Long userId;

    private String swara;
    private Double avgCents;
    private Double inTunePct;

    @Column(columnDefinition = "TEXT")
    private String aiFeedback;

    private LocalDateTime timestamp = LocalDateTime.now();

    // Getters and setters
    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public Long getUserId() { return userId; }
    public void setUserId(Long userId) { this.userId = userId; }
    public String getSwara() { return swara; }
    public void setSwara(String swara) { this.swara = swara; }
    public Double getAvgCents() { return avgCents; }
    public void setAvgCents(Double avgCents) { this.avgCents = avgCents; }
    public Double getInTunePct() { return inTunePct; }
    public void setInTunePct(Double inTunePct) { this.inTunePct = inTunePct; }
    public String getAiFeedback() { return aiFeedback; }
    public void setAiFeedback(String aiFeedback) { this.aiFeedback = aiFeedback; }
    public LocalDateTime getTimestamp() { return timestamp; }
    public void setTimestamp(LocalDateTime timestamp) { this.timestamp = timestamp; }
}
